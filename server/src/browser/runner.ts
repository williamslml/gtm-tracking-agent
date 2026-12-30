/**
 * Orquesta las sesiones de Playwright para el QA suite.
 * Cada item de `browser_run_qa_suite` corre en su propia sesión (browser +
 * contexto + página) identificada por un sessionId — así `browser_get_datalayer`,
 * `browser_get_network_calls` y `browser_screenshot` pueden inspeccionar
 * después el resultado de un item puntual, sin depender de que los demás
 * items del mismo lote sigan corriendo.
 *
 * Las sesiones quedan vivas en memoria un rato (SESSION_TTL_MS) para permitir
 * esa inspección posterior, y se limpian solas en la siguiente ejecución.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { installGtmPreview } from './route-interceptor.js';
import { matchesDataLayerEntry, buildDataLayerMatcher, readDataLayer, waitForDataLayerEvent } from './datalayer.js';
import type { BrowserRunQaSuiteConfig, Interaction, NetworkCall, QaSuiteItem, QASuiteResult } from './types.js';
import { hasStopped, PAGE_STOPPED } from './responsiveness.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { installLiveTrafficGuard, withoutGuardFailures } from './live-traffic-guard.js';
import { contextOptionsFor } from './page-conditions.js';
import { viewNetworkCall, type NetworkCallView } from './network-view.js';
import { captureNetwork } from './network-capture.js';
import {
  sessions,
  pendingBrowsers,
  evictStaleSessions,
  ensureEvictionTimerStarted,
  openBrowser,
  throwIfJobCancelled,
  getSession,
  closeQaSession,
  type BrowserLauncher,
  defaultLauncher,
} from './sessions.js';
import { describePageProblems, describePayloadProblem } from './qa-checks.js';
import { runInteractionsWithSdkReady } from './qa-interactions.js';
import { installSdkWatch } from './sdk-watch.js';
import { attributionProblem } from './attribution.js';
import { runNetworkSmoke } from './qa-network-smoke.js';
import { finalizeQaItem } from './qa-finalize.js';
import { watchQaEvidence, type QaEvidenceResult, type QaItemSetup } from './qa-evidence.js';
import { collectPageProblems, installNavigationDelay, installQaJsHooksIfEnabled } from './qa-page-setup.js';
import { evidenceFolder } from '../store/evidence.js';
import { childLogger } from '../lib/logger.js';
export { runEventConfigPreview } from './event-config-preview.js';
export { runPairedQaSuite } from './paired-qa.js';
export { type FindElementResult, findElement } from './discovery.js';
export { type BrowserLauncher, CHROME_USER_AGENT, closeAllQaSessions, resetSessionsForTests } from './sessions.js';

const log = childLogger('browser.runner');

export async function runQaSuite(
  config: BrowserRunQaSuiteConfig,
  launchBrowser: BrowserLauncher = defaultLauncher,
  /**
   * `live`: validación en vivo del Catálogo (ver `runLiveCheck`). La página
   * carga el contenedor PUBLICADO tal cual: no se intercepta `gtm.js` ni se
   * usa ningún environment de QA.
   */
  options: { live?: boolean; answerSiteWrites?: boolean } = {}
): Promise<QASuiteResult[]> {
  ensureEvictionTimerStarted();
  evictStaleSessions();
  const defaultTimeoutMs = Number(process.env.QA_TARGET_TIMEOUT_MS ?? 5000);
  const results: QASuiteResult[] = [];

  /** Una corrida completa del item: navegador, sesión y veredicto propios. */
  const runItemOnce = async (item: QaSuiteItem & QaItemSetup): Promise<QaEvidenceResult> => {
    const sessionId = randomUUID();
    const browser = await openBrowser(launchBrowser);
    const context = await newGuardedContext(browser, contextOptionsFor(item.viewport));
    await installQaJsHooksIfEnabled(context);
    await installSdkWatch(context);
    const page = await context.newPage();
    const networkCalls: NetworkCall[] = [];
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];
    /** URLs abortadas: su cuerpo no es legible (ver `tracking/payload.ts`). */
    const abortedUrls = new Set<string>();

    collectPageProblems(page, pageErrors, failedRequests, abortedUrls);
    const settleNetwork = await captureNetwork(context, page, networkCalls, sessionId);
    await installNavigationDelay(context, page);
    // Validación en vivo: ningún hit llega a las plataformas y nada con efectos
    // llega al sitio. Va después del retraso de navegación (gana la última ruta).
    // Las plataformas nunca reciben los envíos de una prueba. Los formularios del sitio solo se bloquean en lo publicado.
    const liveTraffic = await installLiveTrafficGuard(context, networkCalls, {
      blockSiteWrites: options.live === true,
      answerSiteWrites: options.answerSiteWrites,
    });
    const preview = options.live
      ? null
      : await installGtmPreview(
          context,
          { authorizationCode: config.authorizationCode, environmentId: config.environmentId },
          config.containerConfigs
        );
    const evidence = await watchQaEvidence(page, item, config.baseUrl, !options.live);
    const beforeInteraction = async (interaction: Interaction, index: number): Promise<void> => {
      if (interaction.type !== 'goto') liveTraffic.isActing = true;
      await evidence.beforeInteraction(interaction, index);
    };
    const finalize = async (result: QASuiteResult): Promise<QASuiteResult> => {
      const finalized = await finalizeQaItem(
        { page, item, sessionId, baseUrl: config.baseUrl, networkCalls, abortedUrls, settleNetwork },
        result
      );
      return {
        ...(await evidence.finish(preview?.check(finalized) ?? finalized)),
        pageErrors: withoutGuardFailures(finalized.pageErrors),
        failedRequests: withoutGuardFailures(finalized.failedRequests),
        sentToSite: liveTraffic.sentToSite,
        ...(hasStopped(page) ? { passed: false, error: PAGE_STOPPED } : {}),
        liveTraffic: {
          blockedPlatformHits: [...liveTraffic.blockedPlatformHits],
          blockedSiteRequests: [...liveTraffic.blockedSiteRequests],
        },
      };
    };
    sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
    pendingBrowsers.delete(browser);

    try {
      await gotoPublicUrl(page, config.baseUrl);
      // Tag base (sin evento esperado): se valida por red, no por
      // dataLayer. Ver `runNetworkSmoke`.
      const smokeByNetwork = (item.networkMatch?.length ?? 0) > 0 || (item.networkMatchAll?.length ?? 0) > 0;
      if (smokeByNetwork && !item.expectedEvent) {
        const evidencia = await runNetworkSmoke(page, item, networkCalls, defaultTimeoutMs, beforeInteraction);
        return finalize({
          itemId: item.itemId,
          sessionId,
          passed: true,
          expectedEvent: '',
          observedDataLayer: await readDataLayer(page),
          matchedNetworkFragments: evidencia.matchedNetworkFragments,
          hitCount: evidencia.hitCount,
          pageErrors,
          failedRequests,
        });
      }

      if (!item.expectedEvent) {
        // Falla cerrado: un item sin evento esperado NI fragmentos de red NI contrato por plataforma no tiene
        // nada que validar, y un `expectedEvent` vacío coincide con cualquier entrada del dataLayer.
        // `platformExpectations` también cuenta: es la forma preferida de verificar una plataforma.
        const sinContrato = (item.platformExpectations ?? []).length === 0;
        if (sinContrato) {
          throw new Error(
            'El item no tiene nada que validar: define `expectedEvent` (dataLayer), `networkMatch`/`networkMatchAll` (red) o `platformExpectations` (contrato por plataforma).'
          );
        }
      }
      await runInteractionsWithSdkReady(page, item, item.interactions, defaultTimeoutMs, beforeInteraction);
      // Un item que solo declara `platformExpectations` no espera un evento en el dataLayer: sin esta guarda el
      // matcher queda `undefined` y la espera falla.
      const dataLayerMatcher = buildDataLayerMatcher(item.expectedEvent, item.eventConfig);
      if (dataLayerMatcher) {
        await waitForDataLayerEvent(page, dataLayerMatcher, defaultTimeoutMs);
        const foreign = await attributionProblem(page, item.eventConfig, item.expectedEvent, defaultTimeoutMs);
        if (foreign) throw new Error(foreign);
      }
      const observed = await readDataLayer(page);
      const count = observed.filter((entry) =>
        matchesDataLayerEntry(entry, item.expectedEvent, item.eventConfig)
      ).length;
      if (item.expectHits !== undefined && item.expectedEvent && count !== item.expectHits) {
        throw new Error(
          `Se esperaban ${item.expectHits} evento(s) "${item.expectedEvent}" en el dataLayer y llegaron ${count}: revisa si el tag dispara de más (duplicados) o de menos.`
        );
      }
      // El evento en el dataLayer no prueba que el tag haya enviado: si la prueba pide un envío, tiene que verse.
      const network = smokeByNetwork
        ? await runNetworkSmoke(
            page,
            { ...item, interactions: [], expectHits: undefined },
            networkCalls,
            defaultTimeoutMs
          )
        : null;
      // Forma del payload: nombre en snake_case y parámetros declarados con
      // valor. Sin esto, un evento que llega con el nombre correcto pero sin sus
      // parámetros pasaba igual.
      let payloadProblem = '';
      let payloadWarnings: string[] = [];
      if (item.validatePayload) {
        const shape = describePayloadProblem(observed, item);
        if (shape?.problem) payloadProblem = shape.problem;
        payloadWarnings = shape?.warnings ?? [];
      }
      return finalize({
        itemId: item.itemId,
        sessionId,
        passed: payloadProblem === '',
        expectedEvent: item.expectedEvent,
        observedDataLayer: observed,
        pageErrors,
        failedRequests,
        ...(network ? { matchedNetworkFragments: network.matchedNetworkFragments } : {}),
        ...(payloadProblem ? { error: payloadProblem } : {}),
        ...(payloadWarnings.length > 0 ? { payloadWarnings } : {}),
        ...(item.expectHits !== undefined && item.expectedEvent ? { hitCount: count } : {}),
      });
    } catch (error) {
      const base = error instanceof Error ? error.message : 'error desconocido durante el QA';
      return finalize({
        itemId: item.itemId,
        sessionId,
        passed: false,
        expectedEvent: item.expectedEvent,
        observedDataLayer: await readDataLayer(page).catch(() => []),
        pageErrors,
        failedRequests,
        error: `${base}${describePageProblems(withoutGuardFailures(pageErrors), withoutGuardFailures(failedRequests), item)}`,
      });
    }
  };

  for (const rawItem of config.items) {
    // Un evento nativo no pasa por el SDK: sin eventConfig no se espera su
    // motor, no se arma un matcher de dataLayer con él y no se re-dispara un
    // `custom.track` (ver finalizeQaItem); el veredicto sale del hit de red.
    const item: QaSuiteItem & QaItemSetup =
      rawItem.taggingStyle === 'native' ? { ...rawItem, eventConfig: undefined } : rawItem;
    const runs = Math.max(1, Math.floor(item.runs ?? 1));
    const outcomes: QaEvidenceResult[] = [];
    for (let run = 0; run < runs; run++) {
      // Solo se puede consultar la última corrida, que es la del resultado.
      if (run > 0) await closeQaSession(outcomes[run - 1]!.sessionId);
      outcomes.push(await runItemOnce(item));
      throwIfJobCancelled();
      if (outcomes.at(-1)!.sentToSite) break;
    }
    const pasaron = outcomes.filter((outcome) => outcome.passed).length;
    if (pasaron === 0 || pasaron === outcomes.length) {
      // Resultado estable: vale la última corrida (es la que tiene la evidencia).
      const stoppedAfterSending = outcomes.length < runs;
      results.push({ ...outcomes[outcomes.length - 1]!, ...(stoppedAfterSending ? { stoppedAfterSending } : {}) });
      continue;
    }
    // Intermitente: no sirve como veredicto.
    const last = outcomes[outcomes.length - 1]!;
    delete last.context?.screenshot;
    results.push({
      ...last,
      passed: false,
      error: `El item es INTERMITENTE: ${pasaron} de ${outcomes.length} corridas pasaron (${outcomes
        .map((outcome) => (outcome.passed ? 'ok' : 'falló'))
        .join(
          ', '
        )}). Un resultado que no se repite no sirve como QA: revisa los timeouts, el selector o si algo de la página carga a veces.`,
    });
  }

  log.info({ itemCount: config.items.length }, 'lote de QA de navegador completado');
  return results;
}

/**
 * Validación en vivo de un evento ya publicado («Volver a validar» del
 * Catálogo): misma corrida que el QA (guardas de navegación, interacciones,
 * dataLayer, detección por red y contrato por plataforma), pero contra el
 * sitio publicado y sin ninguna llamada a GTM. El navegador se cierra apenas
 * termina: nadie inspecciona después estas sesiones y la validación
 * automática puede encadenar muchas.
 */
export async function runLiveCheck(
  config: { baseUrl: string; item: QaSuiteItem; answerSiteWrites?: boolean },
  launchBrowser: BrowserLauncher = defaultLauncher
): Promise<QASuiteResult> {
  const [result] = await runQaSuite(
    { baseUrl: config.baseUrl, authorizationCode: '', environmentId: '', items: [config.item] },
    launchBrowser,
    { live: true, answerSiteWrites: config.answerSiteWrites }
  );
  await closeQaSession(result!.sessionId);
  return result!;
}

export async function getSessionDataLayer(sessionId: string) {
  const { page, isolation } = getSession(sessionId);
  const entries = await readDataLayer(page);
  return isolation ? isolation.dataLayer(entries) : entries;
}

export function getSessionNetworkCalls(sessionId: string, filter: string): NetworkCallView[] {
  const { networkCalls, isolation } = getSession(sessionId);
  // Se filtra sobre lo que se muestra: filtrar lo crudo dejaría adivinar un valor oculto.
  const calls = (isolation ? isolation.network(networkCalls) : networkCalls).map(viewNetworkCall);
  if (!filter) return calls;
  return calls.filter((call) => call.url.includes(filter));
}

/**
 * A diferencia de getSession(), nunca lanza — la llama
 * discovery-screenshot.ts al registrar el pending item, potencialmente
 * mucho después de que la sesión venció o se evictó; la ausencia de foto es
 * una degradación silenciosa, nunca un error.
 */
export function getSessionDiscoveryScreenshot(sessionId: string): string | undefined {
  return sessions.get(sessionId)?.discoveryScreenshot;
}

export async function takeSessionScreenshot(sessionId: string): Promise<{ path: string }> {
  const { page } = getSession(sessionId);
  const path = join(evidenceFolder(), `${sessionId}.png`);
  await page.screenshot({ path });
  return { path };
}
