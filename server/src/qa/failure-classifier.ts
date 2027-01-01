/**
 * Clasificación de fallos de QA: qué se puede reintentar (selectores, triggers mal configurados) y qué pasa
 * a 'in_review' de inmediato. Máximo 3 intentos POR ITEM, nunca por workspace completo.
 *
 * El resultado del QA de navegador solo trae un mensaje de error de Playwright, no una categoría: es
 * una heurística por texto, no infalible. Cuando el mensaje no encaja en ningún patrón o se agotan los
 * intentos, pasa a 'in_review' en vez de reintentar a ciegas.
 */
import type { QASuiteResult } from '../browser/types.js';
import { describeUnreachable, didNotAnswer, looksLikeExternalBlock } from '../browser/external-block.js';
import { PREVIEW_NOT_SERVED } from '../browser/route-interceptor.js';
import { PAGE_PROBLEMS_SEPARATOR, SENT_BEFORE_ACTION } from '../browser/qa-checks.js';
import { SEND_NOT_SEEN } from '../tracking/expectations.js';
import { NOT_EMITTED_BY_CONFIG, UNATTRIBUTABLE } from '../browser/attribution.js';

export const MAX_RETRIES_PER_ITEM = 3;

export type FailureCategory =
  | 'external_block'
  | 'page_unreachable'
  | 'preview_not_served'
  | 'unattributable'
  | 'send_not_seen'
  | 'selector_not_found'
  | 'misconfigured_trigger_or_dynamic_render'
  | 'empty_parameter'
  | 'unexpected_count'
  | 'intermittent'
  | 'wrong_event_name'
  | 'invalid_test'
  | 'emitter_failed'
  | 'unknown';

export type QaAction = 'approved' | 'retry' | 'in_review';

/** Fallos que redacta el propio plugin: su texto ya es la causa y repetir la prueba no la cambia. */
const OWN_FAILURES: ReadonlyArray<[RegExp, FailureCategory]> = [
  [/^(Contrato por plataforma: )?se esperaban \d+ /i, 'unexpected_count'],
  [/^La prueba no dio siempre lo mismo/, 'intermittent'],
  [/^El evento llegó con el nombre /, 'wrong_event_name'],
  [/^La prueba no tiene nada que validar/, 'invalid_test'],
  [/^El constructor nunca envió/, 'emitter_failed'],
  [new RegExp(`^${SENT_BEFORE_ACTION}`), 'misconfigured_trigger_or_dynamic_render'],
];

/** Igual, pero el tag todavía puede llegar a disparar. */
const OWN_NOT_FIRED = /^(No se vio ningún envío a|Timeout: el SDK de la página no registró)/;

/** GTM puede tardar en servir una versión recién creada: hasta aquí, que un tag no dispare no prueba nada. */
const SERVING_MS = 60_000;
/** Espera antes del segundo intento y del tercero. */
const PAGE_WAITS = [2_000, 6_000] as const;
const NETWORK_WAITS = [30_000, 30_000] as const;
const TAG_WAITS = [5_000, 15_000] as const;

/**
 * Cuánto esperar antes de repetir. Un elemento que no apareció depende de la página, no de GTM. Un tag que no disparó
 * puede no estar servido todavía: el último intento nunca se hace antes de `SERVING_MS`.
 */
export function retryDelay(
  category: FailureCategory | null,
  attempt: number,
  versionAgeMs: number,
  isReceivingBuilder = false
): number {
  const index = Math.min(attempt, 2) - 1;
  if (category === 'page_unreachable') return NETWORK_WAITS[index]!;
  if (category === 'selector_not_found' && !isReceivingBuilder) return PAGE_WAITS[index]!;
  const isLast = attempt >= MAX_RETRIES_PER_ITEM - 1;
  return Math.max(TAG_WAITS[index]!, isLast ? SERVING_MS - versionAgeMs : 0);
}

export interface FailureClassification {
  action: QaAction;
  category: FailureCategory | null;
  reason: string;
}

function needsReview(category: FailureCategory, reason: string): FailureClassification {
  return { action: 'in_review', category, reason };
}

function retryOrGiveUp(
  attempt: number,
  category: FailureCategory,
  retryReason: string,
  giveUpReason: string
): FailureClassification {
  if (attempt < MAX_RETRIES_PER_ITEM) {
    return { action: 'retry', category, reason: retryReason };
  }
  return needsReview(category, giveUpReason);
}

/**
 * @param attempt número de intento actual, 1-based (el primero es 1).
 */
export function classifyFailure(result: QASuiteResult, attempt: number): FailureClassification {
  const classification = classify(result, result.sentToSite ? MAX_RETRIES_PER_ITEM : attempt);
  if (result.passed && result.stoppedAfterSending) {
    return {
      ...classification,
      reason: `${classification.reason} No se repitió porque la prueba hizo un envío real al sitio.`,
    };
  }
  if (result.passed || !result.sentToSite) return classification;
  return {
    ...classification,
    reason: `${classification.reason} La prueba hizo un envío real al sitio: volver a probar lo haría otra vez.`,
  };
}

/** Google informa en `gcs` qué se aceptó: `G1`, publicidad y analítica. */
function sentWithoutConsent(result: QASuiteResult): boolean {
  return (result.tracking?.hits ?? []).some(({ platform, request }) => {
    const gcs = URL.parse(request.url)?.searchParams.get('gcs') ?? '';
    return platform === 'ga4' ? /^G1.0/.test(gcs) : /^G10/.test(gcs);
  });
}

function classify(result: QASuiteResult, attempt: number): FailureClassification {
  const tries = result.sentToSite ? '' : ` después de ${MAX_RETRIES_PER_ITEM} intentos`;
  if (result.passed) {
    const reason = result.expectedEvent
      ? 'El evento esperado llegó al dataLayer.'
      : 'El tag generó el envío esperado a la plataforma.';
    return {
      action: 'approved',
      category: null,
      reason: sentWithoutConsent(result)
        ? `${reason} Salió sin el consentimiento de cookies: la prueba no responde el aviso del sitio.`
        : reason,
    };
  }

  const message = result.error ?? '';

  // El bloqueo externo (CAPTCHA, detección de bot, navegación que nunca resuelve) se comprueba PRIMERO, antes
  // que "selector no encontrado": una página bloqueada nunca muestra el contenido real y daría también ese
  // patrón. Heurística compartida (`browser/external-block.ts`) con `findElement`. Nunca se reintenta: pasa
  // directo a revisión humana.
  // Solo sobre el error de Playwright: el detalle agregado de la página (requests abortados con
  // `net::ERR_*`, recursos de Cloudflare, consola con "Forbidden") aparece en casi cualquier sitio y no
  // indica un bloqueo.
  const pageCause = message.split(PAGE_PROBLEMS_SEPARATOR)[0]!;
  if (looksLikeExternalBlock(pageCause)) {
    return needsReview(
      'external_block',
      didNotAnswer(pageCause)
        ? 'La página no respondió. Ábrela en tu navegador: si no carga, espera a que el sitio vuelva y prueba otra vez; si carga, está rechazando la automatización: compruébalo con la vista previa de GTM y apruébalo a mano.'
        : 'La página puede estar bloqueando la automatización, por ejemplo con un CAPTCHA. Compruébalo con la vista previa de GTM y apruébalo a mano.'
    );
  }

  // Sin conexión, dirección equivocada o certificado: no hay nada que aprobar a mano.
  const unreachable = describeUnreachable(pageCause);
  if (unreachable) {
    return unreachable.isTransient
      ? retryOrGiveUp(attempt, 'page_unreachable', 'La página no abrió. Se vuelve a intentar.', unreachable.reason)
      : needsReview('page_unreachable', unreachable.reason);
  }

  // El sitio carga GTM desde su propio dominio o no lo tiene en esa página: repetir no lo cambia.
  if (message.startsWith(PREVIEW_NOT_SERVED)) {
    return needsReview(
      'preview_not_served',
      `${message.split(' | ')[0]!} Comprueba que sea la página correcta. Si el sitio carga GTM desde su propio dominio, pruébalo con la vista previa de GTM y apruébalo a mano.`
    );
  }

  // Antes que las reglas por palabras: el detalle nombra claves como "selector".
  if (message.startsWith(UNATTRIBUTABLE)) {
    return needsReview(
      'unattributable',
      `${message.split(PAGE_PROBLEMS_SEPARATOR)[0]!} Corrígelo y vuelve a probar, o compruébalo con la vista previa de GTM y apruébalo a mano.`
    );
  }
  if (message.startsWith(NOT_EMITTED_BY_CONFIG)) {
    return retryOrGiveUp(
      attempt,
      'misconfigured_trigger_or_dynamic_render',
      'Este tag todavía no envió el evento. Se vuelve a intentar.',
      message.split(PAGE_PROBLEMS_SEPARATOR)[0]!.slice(0, 400)
    );
  }

  // También antes que las reglas por palabras: estos textos nombran "selector" o el dataLayer.
  const cause = message.split(PAGE_PROBLEMS_SEPARATOR)[0]!.slice(0, 400);
  const own = OWN_FAILURES.find(([pattern]) => pattern.test(cause));
  if (own) return needsReview(own[1], cause);
  if (OWN_NOT_FIRED.test(cause)) {
    return retryOrGiveUp(attempt, 'misconfigured_trigger_or_dynamic_render', `${cause} Se vuelve a intentar.`, cause);
  }

  // El píxel recibió la llamada y su envío no se vio: puede faltar tiempo o que no se deje ver.
  const contract = /^Contrato por plataforma: (.*)$/s.exec(cause)?.[1];
  if (contract?.split('; ').every((problem) => problem.startsWith(SEND_NOT_SEEN))) {
    return retryOrGiveUp(
      attempt,
      'send_not_seen',
      'El envío a la plataforma todavía no se vio salir. Se vuelve a intentar.',
      'Sin comprobar: la página llamó al píxel con el evento, pero no se vio salir el envío. Compruébalo con la vista previa de GTM: si sale, apruébalo a mano; si no, revisa el tag.'
    );
  }

  // Falla del contrato por plataforma (`tracking/expectations.ts`): el hit no apareció, o apareció sin el
  // evento o los parámetros esperados. Tiene regla propia para que el detalle llegue al motivo.
  if (/contrato por plataforma/i.test(message)) {
    return retryOrGiveUp(
      attempt,
      'misconfigured_trigger_or_dynamic_render',
      'El envío a la plataforma todavía no llegó con su evento y sus parámetros. Se vuelve a intentar.',
      message.slice(0, 400)
    );
  }

  if (/selector|element.*not (found|visible)|waiting for (locator|selector)/i.test(message)) {
    return retryOrGiveUp(
      attempt,
      'selector_not_found',
      'Todavía no se encontró el elemento en la página. Se vuelve a intentar.',
      `No se encontró el elemento en la página${tries}. Revisa si cambió, corrige el selector y vuelve a probar.`
    );
  }

  if (/timeout.*(waiting for function|dataLayer)/i.test(message)) {
    // Ambiguo entre "trigger mal configurado" (reintentable) y "elemento se
    // re-renderiza dinámicamente" (no reintentable) — el mensaje de timeout
    // por sí solo no distingue los dos casos, así que se reintenta hasta
    // agotar intentos y luego se deja a revisión humana.
    return retryOrGiveUp(
      attempt,
      'misconfigured_trigger_or_dynamic_render',
      'El evento esperado todavía no llegó. Se vuelve a intentar.',
      `El evento esperado no llegó${tries}. Revisa el trigger y si el sitio espera que se acepte el aviso de cookies, que la prueba no responde. Corrígelo y vuelve a probar.`
    );
  }

  // "sin valor" es el texto que emite el runner cuando un parámetro declarado llega vacío.
  if (/undefined|empty|vacío|sin valor/i.test(message)) {
    return needsReview(
      'empty_parameter',
      'Un parámetro llegó vacío porque ese dato no está en la página. Corrige de dónde sale y vuelve a probar.'
    );
  }

  return needsReview('unknown', 'No se pudo identificar la causa del fallo. Revisa las evidencias y vuelve a probar.');
}
