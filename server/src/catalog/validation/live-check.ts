/**
 * «Volver a validar» un evento YA PUBLICADO contra el sitio real.
 *
 * Sin GTM: no crea versiones, no usa environments ni llama a la API de Tag
 * Manager. Abre la página en el navegador de QA (con las mismas guardas de
 * navegación y SSRF, `browser/navigation-guard.ts`), repite las interacciones
 * guardadas en la prueba del evento (la del QA aprobado que enlaza el
 * catálogo) y verifica:
 *
 * - Eventos del SDK: el push al dataLayer (`custom.track`/`ecommerce.track`
 *   con su `event_name`), igual que el QA.
 * - Eventos nativos de plataforma: el hit de red de la plataforma
 *   (`tracking/`), con su evento y parámetros. Se pasa el `taggingStyle`
 *   guardado en la prueba para que el runner aplique exactamente la misma
 *   lógica que el QA de Pendientes (sin espera del SDK ni matcher de
 *   dataLayer, ver `browser/runner.ts` y `gtm/tagging-style-qa.ts`). Una prueba
 *   sin estilo es del SDK.
 *
 * Si el contenedor tiene roles confirmados, la página de la prueba tiene que
 * caer dentro de su alcance (`gtm/container-roles.ts`): fuera de él el
 * contenedor no carga, así que no se valida ni se marca como fallido.
 *
 * El motivo de un fallo se guarda en lenguaje simple; el error técnico queda
 * en la evidencia para quien necesite depurar.
 */
import type { QASuiteResult, QaSuiteItem } from '../../browser/types.js';
import type { QaItemSetup } from '../../browser/qa-evidence.js';
import { runLiveCheck } from '../../browser/runner.js';
import { NOT_EMITTED_BY_CONFIG, UNATTRIBUTABLE } from '../../browser/attribution.js';
import { looksLikeExternalBlock } from '../../browser/external-block.js';
import { PAGE_STOPPED } from '../../browser/responsiveness.js';
import { PAGE_PROBLEMS_SEPARATOR, SENT_BEFORE_ACTION } from '../../browser/qa-checks.js';
import { getContainerRole, isUrlInScope, type ContainerRoleRecord } from '../../gtm/container-roles.js';
import { findConfirmedContractForItem } from '../../gtm/contracts.js';
import { getPendingItem, type PendingItemRecord } from '../../gtm/pending-items.js';
import type { QASpec } from '../../gtm/types.js';
import type { CatalogValidation } from '../../store/state.js';
import { visitedUrls } from '../../mcp/sites.js';
import type { CatalogRow } from '../query.js';
import { SEND_NOT_SEEN } from '../../tracking/expectations.js';

export type ValidationOutcome = CatalogValidation['outcome'];
export type CheckedVia = NonNullable<CatalogValidation['checkedVia']>;

export interface LiveCheckEvidence {
  pageUrl: string;
  /** Últimos eventos que se vieron en el dataLayer (solo el nombre). */
  observedEvents: string[];
  /** Hits de plataformas que se detectaron en la página. */
  platformHits: Array<{ platform: string; event: string | null; accountId: string | null }>;
  pageErrors: string[];
  failedRequests: string[];
  /** Error técnico del navegador, recortado. Solo para depurar. */
  technicalDetail: string | null;
  /** Hits de plataforma capturados y abortados: ninguno llegó a la plataforma. */
  blockedPlatformHits?: number;
  /** Envíos al sitio abortados para no crear formularios, compras ni registros reales. */
  blockedSiteRequests?: Array<{ method: string; url: string }>;
}

export const ELEMENT_MISSING_REASON =
  'El elemento ya no existe en la página o cambió. Por eso no se pudo repetir la acción del evento.';

export const SIDE_EFFECT_BLOCKED_REASON =
  'Para llegar al evento, la página intentó enviar datos al sitio, por ejemplo un formulario o una compra. La validación lo bloquea para no crear envíos reales, así que este evento hay que revisarlo a mano.';

export const SIMULATED_SITE_REASON =
  'El evento llegó al repetir la acción en el sitio publicado. La página envía datos al sitio para llegar a él: ese envío no salió y se contestó con un éxito simulado, así que no se comprobó que el sitio lo acepte.';

export const NOTHING_TO_CHECK_REASON =
  'La prueba guardada no dice qué debe llegar, así que no demuestra nada. Regístrala otra vez con `manage`.';

export interface LiveCheckOutcome {
  outcome: ValidationOutcome;
  reason: string;
  checkedVia: CheckedVia | null;
  evidence: LiveCheckEvidence | null;
}

export type LiveCheckRunner = (config: {
  baseUrl: string;
  item: QaSuiteItem;
  answerSiteWrites?: boolean;
}) => Promise<QASuiteResult>;

const MAX_LIST = 10;
const MAX_TECHNICAL_DETAIL = 600;

export function checkedViaFor(
  spec: Pick<
    QASpec,
    'eventConfig' | 'expectedEvent' | 'platformExpectations' | 'networkMatch' | 'networkMatchAll' | 'taggingStyle'
  >
): CheckedVia {
  // Un evento nativo no pasa por el SDK: el runner ignora su eventConfig.
  if (spec.taggingStyle === 'native') return 'network';
  const byDataLayer = Boolean(spec.eventConfig) || Boolean(spec.expectedEvent);
  const byNetwork =
    (spec.platformExpectations?.length ?? 0) > 0 ||
    (spec.networkMatch?.length ?? 0) > 0 ||
    (spec.networkMatchAll?.length ?? 0) > 0;
  if (byDataLayer && byNetwork) return 'both';
  return byNetwork ? 'network' : 'datalayer';
}

/** Una prueba que no espera nada pasaría siempre: no demuestra que el evento llegue. */
function hasSomethingToCheck(spec: QASpec): boolean {
  const byNetwork = [spec.platformExpectations, spec.networkMatch, spec.networkMatchAll].some(
    (list) => (list?.length ?? 0) > 0
  );
  return byNetwork || (spec.taggingStyle !== 'native' && Boolean(spec.eventConfig || spec.expectedEvent));
}

/**
 * Prueba guardada del evento. En un evento cruzado entre dos contenedores, el
 * lado receptor no tiene interacciones propias: se repiten las del emisor,
 * que en el sitio publicado cargan los dos contenedores a la vez.
 */
async function loadSpec(row: CatalogRow): Promise<{ spec: QASpec; item: PendingItemRecord } | null> {
  if (!row.qaItemId) return null;
  const item = await getPendingItem(row.qaItemId).catch(() => null);
  if (!item?.qaSpec) return null;
  if (item.qaSpec.interactions.length > 0) return { spec: item.qaSpec, item };

  const contract = await findConfirmedContractForItem(item.id).catch(() => null);
  if (!contract || contract.receiverItemId !== item.id || !contract.emitterItemId) return { spec: item.qaSpec, item };
  const emitter = await getPendingItem(contract.emitterItemId).catch(() => null);
  if (!emitter?.qaSpec) return { spec: item.qaSpec, item };
  return { spec: { ...item.qaSpec, interactions: emitter.qaSpec.interactions }, item };
}

/** Las direcciones que abre la prueba guardada de un evento. */
export async function urlsOf(row: CatalogRow): Promise<string[]> {
  const loaded = await loadSpec(row);
  return loaded ? visitedUrls(loaded.spec.baseUrl, loaded.spec.interactions) : [];
}

export function toSuiteItem(itemId: string, spec: QASpec, isBase?: boolean): QaSuiteItem & QaItemSetup {
  return {
    itemId,
    interactions: spec.interactions,
    expectedEvent: spec.expectedEvent,
    eventConfig: spec.eventConfig,
    networkMatch: spec.networkMatch,
    networkMatchAll: spec.networkMatchAll,
    expectHits: spec.expectHits,
    validatePayload: spec.validatePayload,
    platformExpectations: spec.platformExpectations,
    isBase,
    taggingStyle: spec.taggingStyle,
    viewport: spec.viewport,
    // Sin esto se revalida contra la respuesta real y un evento de error o de lista vacía se da por caído.
    simulate: spec.simulate,
    // Una sola corrida: una validación encadena muchos eventos.
    runs: 1,
  };
}

/** Motivo en lenguaje simple a partir del error técnico del navegador. */
export function explainLiveFailure(result: QASuiteResult): { outcome: ValidationOutcome; reason: string } {
  if (result.passed)
    return { outcome: 'passed', reason: 'El evento llegó al repetir la acción en el sitio publicado.' };
  const message = result.error ?? '';
  const browserError = message.split(PAGE_PROBLEMS_SEPARATOR)[0] ?? '';

  // Sitio fuera de línea: se mira antes que el bloqueo externo, cuya
  // heurística también abarca los `net::ERR_*` en general.
  if (
    /no se pudo resolver el dominio|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(REFUSED|TIMED_OUT|RESET|CLOSED)|ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED/i.test(
      browserError
    )
  ) {
    return {
      outcome: 'unavailable',
      reason: 'No se pudo abrir la página. Revisa que el sitio esté en línea y vuelve a validar.',
    };
  }
  if (looksLikeExternalBlock(browserError)) {
    return {
      outcome: 'unavailable',
      reason: 'El sitio bloqueó la revisión automática, por ejemplo con un CAPTCHA. Revisa el evento a mano.',
    };
  }
  // Mensajes de las guardas de navegación (`lib/ssrf-guard.ts`).
  if (/no se admite|protocolo no permitido|no es v[aá]lida/i.test(browserError)) {
    return {
      outcome: 'unavailable',
      reason: 'La dirección de la página no se puede abrir desde la revisión automática.',
    };
  }
  if (/net::ERR_|page\.goto/i.test(browserError)) {
    return {
      outcome: 'unavailable',
      reason: 'No se pudo abrir la página. Revisa que el sitio esté en línea y vuelve a validar.',
    };
  }
  // Ni la página que se cuelga ni el envío que no se alcanzó a ver dicen que el evento esté mal.
  if (browserError.includes(PAGE_STOPPED)) return { outcome: 'unavailable', reason: PAGE_STOPPED };
  if (browserError.includes(SEND_NOT_SEEN)) {
    return {
      outcome: 'unavailable',
      reason:
        'La página llamó al píxel, pero no se vio salir el envío. Compruébalo con la vista previa de Google Tag Manager.',
    };
  }
  if (browserError.startsWith(UNATTRIBUTABLE)) {
    return { outcome: 'unavailable', reason: browserError };
  }
  if (browserError.startsWith(NOT_EMITTED_BY_CONFIG)) {
    return {
      outcome: 'failed',
      reason: 'El nombre del evento llegó, pero no lo envió este tag. Puede que ya no cargue o no dispare.',
    };
  }
  if (browserError.startsWith(SENT_BEFORE_ACTION)) {
    return {
      outcome: 'failed',
      reason: 'El envío sale al cargar la página y no con la acción del evento. Revisa el trigger del tag.',
    };
  }
  // Antes que el contrato por plataforma: ese texto también cuenta envíos de más.
  const [, expected, sent] = /se esperaban (\d+) env[ií]o\(s\) y salieron (\d+)/i.exec(message) ?? [];
  if (expected && Number(sent) > 0)
    return {
      outcome: 'failed',
      reason: `El envío salió ${sent} veces y se esperaban ${expected}.${Number(sent) > Number(expected) ? ' Puede estar duplicado.' : ''}`,
    };
  if (/contrato por plataforma/i.test(message)) {
    return {
      outcome: 'failed',
      reason: 'La acción se hizo, pero la plataforma no recibió el evento con sus datos.',
    };
  }
  if (
    /selector|locator|element.*not (found|visible)|waiting for (locator|selector)|no node found/i.test(browserError)
  ) {
    return { outcome: 'failed', reason: ELEMENT_MISSING_REASON };
  }
  if (/se esperaban \d+ evento/i.test(browserError)) {
    return { outcome: 'failed', reason: 'El evento llegó más o menos veces de lo esperado. Puede estar duplicado.' };
  }
  if (/sin valor|vac[ií]o|empty|undefined/i.test(browserError)) {
    return { outcome: 'failed', reason: 'El evento llegó, pero le faltan datos: un parámetro llegó vacío.' };
  }
  if (/timeout|waiting for function|dataLayer/i.test(browserError)) {
    return {
      outcome: 'failed',
      reason:
        'El evento no llegó después de repetir la acción en la página. Puede que el tag ya no cargue en el sitio.',
    };
  }
  return { outcome: 'failed', reason: 'El evento no llegó y no se pudo identificar la causa.' };
}

function buildEvidence(baseUrl: string, result: QASuiteResult): LiveCheckEvidence {
  const observedEvents = result.observedDataLayer
    .map((entry) => (typeof entry.event_name === 'string' ? `${entry.event ?? ''}:${entry.event_name}` : entry.event))
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
    .slice(-MAX_LIST)
    .map((name) => name.slice(0, 120));
  return {
    pageUrl: baseUrl,
    observedEvents,
    platformHits: (result.tracking?.hits ?? [])
      .slice(0, MAX_LIST)
      .map((hit) => ({ platform: hit.platform, event: hit.event, accountId: hit.accountId })),
    pageErrors: (result.pageErrors ?? []).slice(0, 5).map((error) => error.slice(0, 200)),
    failedRequests: (result.failedRequests ?? []).slice(0, 5).map((request) => request.slice(0, 200)),
    technicalDetail: result.error ? result.error.slice(0, MAX_TECHNICAL_DETAIL) : null,
    blockedPlatformHits: result.liveTraffic?.blockedPlatformHits.length ?? 0,
    blockedSiteRequests: (result.liveTraffic?.blockedSiteRequests ?? []).slice(0, MAX_LIST).map((request) => ({
      method: request.method,
      url: request.url.slice(0, 200),
    })),
  };
}

/**
 * Si el evento no llegó y la guarda bloqueó un envío al sitio, lo más probable
 * es que el evento dependiera de ese envío (se dispara cuando el formulario
 * responde). No se puede concluir que el evento esté roto: queda sin resultado
 * y se pide revisarlo a mano. Un elemento que ya no existe sí es concluyente.
 */
export function accountForBlockedSideEffects(
  explained: { outcome: ValidationOutcome; reason: string },
  result: QASuiteResult
): { outcome: ValidationOutcome; reason: string } {
  const blocked = result.liveTraffic?.blockedSiteRequests.length ?? 0;
  if (explained.outcome !== 'failed' || blocked === 0 || explained.reason === ELEMENT_MISSING_REASON) return explained;
  return { outcome: 'unavailable', reason: SIDE_EFFECT_BLOCKED_REASON };
}

export const OUT_OF_SCOPE_REASON =
  'La página de la prueba quedó fuera del alcance de este contenedor, así que en ella no carga. Revisa el alcance de la propiedad o corrige el evento.';

export type ContainerRoleLoader = (propertyAlias: string) => Promise<ContainerRoleRecord | null>;

const defaultRoleLoader: ContainerRoleLoader = (propertyAlias) => getContainerRole(propertyAlias).catch(() => null);

export async function runLiveValidation(
  row: CatalogRow,
  runner: LiveCheckRunner = runLiveCheck,
  loadRole: ContainerRoleLoader = defaultRoleLoader
): Promise<LiveCheckOutcome> {
  const loaded = await loadSpec(row);
  if (!loaded) {
    return {
      outcome: 'unavailable',
      reason: 'Este evento no tiene una prueba guardada para repetir. Pídele a Claude que registre una con `manage`.',
      checkedVia: null,
      evidence: null,
    };
  }
  const { spec, item } = loaded;
  const checkedVia = checkedViaFor(spec);
  if (!hasSomethingToCheck(spec))
    return { outcome: 'unavailable', reason: NOTHING_TO_CHECK_REASON, checkedVia: null, evidence: null };
  // Sin roles confirmados no hay alcance declarado: se valida como siempre.
  const role = await loadRole(row.propertyAlias);
  if (role?.confirmed && !isUrlInScope(role.scope, spec.baseUrl)) {
    return { outcome: 'unavailable', reason: OUT_OF_SCOPE_REASON, checkedVia, evidence: null };
  }
  let result: QASuiteResult;
  try {
    result = await runner({ baseUrl: spec.baseUrl, item: toSuiteItem(item.id, spec, item.isBase) });
  } catch (error) {
    // El navegador no llegó a correr (no se pudo abrir Chromium, etc.): no
    // dice nada del evento, así que no cambia su estado.
    return {
      outcome: 'unavailable',
      reason: 'No se pudo abrir el navegador para la revisión. Inténtalo nuevamente en unos minutos.',
      checkedVia,
      evidence: {
        pageUrl: spec.baseUrl,
        observedEvents: [],
        platformHits: [],
        pageErrors: [],
        failedRequests: [],
        technicalDetail: (error instanceof Error ? error.message : String(error)).slice(0, MAX_TECHNICAL_DETAIL),
      },
    };
  }
  let { outcome, reason } = accountForBlockedSideEffects(explainLiveFailure(result), result);
  if (reason === SIDE_EFFECT_BLOCKED_REASON) {
    // Solo sirve para confirmar: una respuesta inventada que no le basta a la página no demuestra un fallo.
    const answered = await runner({
      baseUrl: spec.baseUrl,
      item: toSuiteItem(item.id, spec, item.isBase),
      answerSiteWrites: true,
    }).catch(() => null);
    if (answered?.passed) {
      result = answered;
      outcome = 'passed';
      reason = SIMULATED_SITE_REASON;
    }
  }
  return { outcome, reason, checkedVia, evidence: buildEvidence(spec.baseUrl, result) };
}
