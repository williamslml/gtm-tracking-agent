/**
 * Cierre de un item del QA de navegador: detección por red, hooks de JS y contrato por plataforma.
 */
import type { Page } from 'playwright';
import type { NetworkCall, QaSuiteItem, QASuiteResult } from './types.js';
import { countHits, expectedFromAction, SENT_BEFORE_ACTION } from './qa-checks.js';
import { waitForLateHits } from './qa-interactions.js';
import { releaseSession } from './sessions.js';
import { analyzeTrackingRequests } from '../tracking/registry.js';
import { QA_JS_HOOKS_KEY, type QaJsCall } from '../tracking/js-hooks.js';
import { checkPlatformExpectations, countMatchingHits } from '../tracking/expectations.js';
import { hostnameOf } from '../tracking/providers/shared.js';

/** Lo que la corrida de un item capturó y necesita su cierre. */
export interface QaItemRun {
  page: Page;
  item: QaSuiteItem;
  sessionId: string;
  baseUrl: string;
  networkCalls: NetworkCall[];
  /** URLs abortadas: su cuerpo no es legible (ver `tracking/payload.ts`). */
  abortedUrls: Set<string>;
  settleNetwork: () => Promise<void>;
  /** Cuándo empezó la primera acción de una persona. Falta si la prueba solo abre la página. */
  actedAt?: number;
}

/**
 * Cierra la corrida del item: corre la **detección por red** sobre lo capturado
 * y, si el item tiene `platformExpectations`, las evalúa contra los hits
 * normalizados (en vez de contra fragmentos escritos a mano).
 */
export async function finalizeQaItem(run: QaItemRun, result: QASuiteResult): Promise<QASuiteResult> {
  const { page, item, sessionId, networkCalls, abortedUrls, settleNetwork } = run;
  releaseSession(sessionId);

  const leerHooks = () =>
    page
      .evaluate((clave) => {
        try {
          const crudo = sessionStorage.getItem(clave);
          if (crudo) return JSON.parse(crudo);
        } catch {
          // Sin storage: se cae a la lista en memoria.
        }
        return (globalThis as unknown as Record<string, unknown>)[clave] ?? [];
      }, QA_JS_HOOKS_KEY)
      .catch(() => []);
  const analizarCon = (hooks: unknown, since = 0) =>
    analyzeTrackingRequests(
      networkCalls
        .filter((call) => call.timestamp >= since)
        .map((call) => ({
          url: call.url,
          method: call.method,
          body: call.body,
          resourceType: call.resourceType,
          aborted: abortedUrls.has(call.url),
        })),
      { firstPartyHost: hostnameOf(run.baseUrl), jsCalls: hooks as QaJsCall[] }
    );
  const analizarAhora = async () => {
    await settleNetwork();
    const hooks = await leerHooks();
    return analizarCon(hooks);
  };
  const expectativasContrato = item.platformExpectations ?? [];
  const fromAction = expectedFromAction(item);
  /** Lo esperado llegó, pero nada de eso después de la acción. */
  const isOnlyBeforeAction = (): boolean => {
    const { actedAt } = run;
    if (actedAt === undefined) return false;
    const after = analizarCon([], actedAt).hits;
    const { expectations, fragments } = fromAction;
    return (
      (expectations.length > 0 &&
        expectations.every(
          // Los envíos de Clarity no llevan su cuenta: se deduce de la carga, que quedó antes.
          ({ accountId, ...rest }) =>
            checkPlatformExpectations(after, [rest.platform === 'clarity' ? rest : { ...rest, accountId }]).length > 0
        )) ||
      (countHits(networkCalls, fragments) > 0 &&
        countHits(
          networkCalls.filter((call) => call.timestamp >= actedAt),
          fragments
        ) === 0)
    );
  };
  // Un tag emite unos cientos de ms después del evento, y algunos píxeles esperan a terminar de cargar.
  // Solo se espera: volver a empujar el evento aprobaría un tag que no dispara con la acción real.
  for (let wait = 0; wait < 5 && expectativasContrato.length + fromAction.fragments.length > 0; wait += 1) {
    const { hits } = await analizarAhora();
    if (checkPlatformExpectations(hits, expectativasContrato).length === 0 && !isOnlyBeforeAction()) break;
    await waitForLateHits(page);
  }
  const countsHits =
    expectativasContrato.length > 0 &&
    item.expectHits !== undefined &&
    !item.expectedEvent &&
    !item.networkMatchAll?.length &&
    !item.networkMatch?.length;
  if (countsHits) await waitForLateHits(page);

  // Segunda fuente de evidencia: las llamadas a los SDK capturadas en la
  // página (ver `tracking/js-hooks.ts`). Si la página ya se cerró, no hay
  // hooks y se sigue con la red.
  const jsCalls = await leerHooks();
  await settleNetwork();
  const tracking = analizarCon(jsCalls);
  const enriched: QASuiteResult = { ...result, tracking };
  const expectations = item.platformExpectations ?? [];
  const problems = checkPlatformExpectations(tracking.hits, expectations);
  if (problems.length === 0 && isOnlyBeforeAction()) {
    const error = `${SENT_BEFORE_ACTION}: el tag dispara al cargar la página, no con la acción. Revisa su trigger. Si el evento sí es de la carga, quita las acciones de la prueba.`;
    return { ...enriched, passed: false, error: enriched.passed ? error : `${enriched.error ?? ''} | ${error}`.trim() };
  }
  if (expectations.length === 0) return enriched;
  // Sin un evento propio en la capa de datos, lo que se cuenta son los envíos.
  if (problems.length === 0 && countsHits) {
    enriched.hitCount = countMatchingHits(tracking.hits, expectations);
    if (enriched.hitCount !== item.expectHits)
      problems.push(
        `se esperaban ${item.expectHits} envío(s) y salieron ${enriched.hitCount}: revisa si el tag dispara de más o de menos`
      );
  }
  if (problems.length === 0) return enriched;
  const detalle = `Contrato por plataforma: ${problems.join('; ')}`;
  return enriched.passed
    ? { ...enriched, passed: false, error: detalle }
    : { ...enriched, error: `${enriched.error ?? ''} | ${detalle}`.trim() };
}
