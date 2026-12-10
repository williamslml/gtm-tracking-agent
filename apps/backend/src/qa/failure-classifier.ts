/**
 * Clasificación de fallos de QA — ver ARCHITECTURE.md
 * sección 10, tabla completa de qué es corregible automáticamente
 * (selectores, triggers mal configurados) y qué debe pasar a
 * 'in_review' de inmediato.
 * Regla: máximo 3 intentos POR ITEM, nunca por workspace completo.
 *
 * El QASuiteResult de browser_run_qa_suite solo trae un mensaje de error
 * de Playwright, no una categoría estructurada — esta heurística por
 * substring es una primera aproximación razonable, no infalible. Cuando
 * el mensaje no encaja en ningún patrón conocido, o cuando se agotaron los
 * intentos, se pasa a 'in_review' en vez de arriesgar un reintento a
 * ciegas (ver la fila de la tabla sobre re-renderizado dinámico: "difícil
 * de distinguir de un error de config" — ante la duda, revisión humana).
 */
import type { QASuiteResult } from '../browser/types.js';
import { looksLikeExternalBlock } from '../browser/external-block.js';
import { PAGE_PROBLEMS_SEPARATOR } from '../browser/qa-checks.js';

export const MAX_RETRIES_PER_ITEM = 3;

export type FailureCategory =
  'external_block' | 'selector_not_found' | 'misconfigured_trigger_or_dynamic_render' | 'empty_parameter' | 'unknown';

export type QaAction = 'approved' | 'retry' | 'in_review';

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
  if (result.passed) {
    return { action: 'approved', category: null, reason: 'El evento esperado llegó al dataLayer.' };
  }

  const message = result.error ?? '';

  // Bloqueo externo (CAPTCHA, detección de bot, navegación que nunca
  // resuelve) — se chequea PRIMERO, antes que "selector no encontrado":
  // una página bloqueada nunca llega a renderizar el contenido real, así
  // que el mismo fallo de fondo podría matchear ese patrón también, y
  // reintentar 3 veces contra el mismo bloqueo no sirve de nada. Heurística
  // compartida (`browser/external-block.ts`) con `findElement` — Playwright
  // no da un código estructurado. Nunca se reintenta: pasa directo a
  // revisión humana (ver ARCHITECTURE.md 7.7, "QA humano").
  // Solo sobre el error de Playwright: el detalle agregado de la página (requests
  // abortados con `net::ERR_*`, recursos de Cloudflare, consola con "Forbidden")
  // aparece en casi cualquier sitio real y no indica un bloqueo.
  if (looksLikeExternalBlock(message.split(PAGE_PROBLEMS_SEPARATOR)[0]!)) {
    return needsReview(
      'external_block',
      'La página puede estar bloqueando la automatización, por ejemplo con un CAPTCHA. Revísalo con el QA manual antes de aprobar.'
    );
  }

  // Falla del contrato por plataforma (`tracking/expectations.ts`): el hit de la
  // plataforma no apareció, o apareció sin el evento/los parámetros esperados. Sin
  // esta regla el detalle se perdía y el item terminaba en "no se pudo identificar
  // la causa" (bug real detectado el 2026-09-19 con la prueba negativa del item de
  // GA4). Se usa una categoría existente a propósito: el vocabulario de categorías
  // está cerrado (ver apps/frontend/lib/demo-data.ts).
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
      'No se encontró el elemento en la página después de 3 intentos. Revisa si cambió y valídalo con el QA manual.'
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
      'El evento esperado no llegó después de 3 intentos. Revísalo con el QA manual.'
    );
  }

  // "sin valor" es el texto que emite el runner cuando un parámetro declarado
  // llega vacío; sin incluirlo acá la categoría `empty_parameter` era inalcanzable
  // y el motivo accionable se perdía en `unknown` (auditoría 2026-09-19).
  if (/undefined|empty|vacío|sin valor/i.test(message)) {
    return needsReview(
      'empty_parameter',
      'Un parámetro llegó vacío porque ese dato no está en la página. Revísalo con el QA manual.'
    );
  }

  return needsReview('unknown', 'No se pudo identificar la causa del fallo. Revísalo con el QA manual.');
}
