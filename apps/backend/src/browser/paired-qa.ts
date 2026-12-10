/**
 * QA cruzado entre dos contenedores: emisor y receptor comparten una sola sesión de navegador.
 */
import { randomUUID } from 'node:crypto';
import { buildGtmRouteHandler, GTM_SCRIPT_PATTERN } from './route-interceptor.js';
import { buildDataLayerMatcher, readDataLayer, waitForDataLayerEvent } from './datalayer.js';
import type { DataLayerEvent, NetworkCall, PairedQaSuiteConfig, QaSuiteItem, QASuiteResult } from './types.js';
import { childLogger } from '../lib/logger.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { captureNetwork } from './network-capture.js';
import { analyzeTrackingRequests } from '../tracking/registry.js';
import { checkPlatformExpectations } from '../tracking/expectations.js';
import { sessions, pendingBrowsers, evictStaleSessions, ensureEvictionTimerStarted, releaseSession, type BrowserLauncher, defaultLauncher } from './sessions.js';
import { describePayloadProblem } from './qa-checks.js';
import { runInteractionsWithSdkReady } from './qa-interactions.js';
import { collectPageProblems } from './qa-page-setup.js';
import { hostnameOf } from '../tracking/providers/shared.js';

const log = childLogger('browser.runner');

/**
 * QA cruzado real (ver PairedQaSuiteConfig, browser/types.ts) — emisor y
 * receptor comparten UNA sola sesión/página, a diferencia de `runQaSuite`
 * (que le da una sesión propia a cada item). Se navega una sola vez, se
 * ejecutan las interactions del EMISOR (el receptor no tiene — reacciona al
 * mismo dataLayer push), y se chequea el `expectedEvent` de cada uno por
 * separado sobre el mismo `page` — normalmente el mismo nombre de evento
 * para los dos, `waitForDataLayerEvent` resuelve al toque la segunda vez
 * porque ya está en el dataLayer, no espera un push nuevo.
 */
export async function runPairedQaSuite(
  config: PairedQaSuiteConfig,
  launchBrowser: BrowserLauncher = defaultLauncher
): Promise<[QASuiteResult, QASuiteResult]> {
  const sessionId = randomUUID();
  try {
    return await runPairedSession(config, launchBrowser, sessionId);
  } finally {
    releaseSession(sessionId);
  }
}

async function runPairedSession(
  config: PairedQaSuiteConfig,
  launchBrowser: BrowserLauncher,
  sessionId: string
): Promise<[QASuiteResult, QASuiteResult]> {
  ensureEvictionTimerStarted();
  evictStaleSessions();
  const defaultTimeoutMs = Number(process.env.QA_TARGET_TIMEOUT_MS ?? 5000);
  const browser = await launchBrowser();
  pendingBrowsers.set(browser, Date.now());
  const context = await newGuardedContext(browser);
  const page = await context.newPage();
  const networkCalls: NetworkCall[] = [];
  const settleNetwork = await captureNetwork(context, page, networkCalls, sessionId);
  // Igual que en la prueba de un solo elemento: un envío cancelado no tiene cuerpo legible.
  const abortedUrls = new Set<string>();
  collectPageProblems(page, [], [], abortedUrls);

  // Sin fallback de authorizationCode/environmentId "por defecto" — acá
  // SIEMPRE hay 2 contenedores reales, containerConfigs los cubre a los
  // dos; un gtm.js de un tercer contenedor no listado (no debería pasar en
  // este flujo) simplemente no recibe gtm_auth/gtm_preview.
  await context.route(
    GTM_SCRIPT_PATTERN,
    buildGtmRouteHandler({ authorizationCode: '', environmentId: '' }, config.containerConfigs)
  );

  sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
  pendingBrowsers.delete(browser);

  function failBoth(reason: string, observedDataLayer: DataLayerEvent[] = []): [QASuiteResult, QASuiteResult] {
    return [
      {
        itemId: config.emitter.itemId,
        sessionId,
        passed: false,
        expectedEvent: config.emitter.expectedEvent,
        observedDataLayer,
        error: reason,
      },
      {
        itemId: config.receiver.itemId,
        sessionId,
        passed: false,
        expectedEvent: config.receiver.expectedEvent,
        observedDataLayer,
        error: 'El emisor nunca disparó el evento esperado. Revisa el resultado del tag emisor para ver el detalle.',
      },
    ];
  }

  try {
    await gotoPublicUrl(page, config.baseUrl);
    // Mismo motivo que en runQaSuite (ver `runInteractionsWithSdkReady`): el
    // QA no interactúa antes de que el registro del emisor exista.
    await runInteractionsWithSdkReady(page, config.emitter, config.emitter.interactions, defaultTimeoutMs);
    await waitForDataLayerEvent(
      page,
      buildDataLayerMatcher(config.emitter.expectedEvent, config.emitter.eventConfig),
      defaultTimeoutMs
    );
  } catch (error) {
    const observedDataLayer = await readDataLayer(page).catch(() => []);
    return failBoth(error instanceof Error ? error.message : 'error desconocido durante el QA', observedDataLayer);
  }

  const emitterResult: QASuiteResult = {
    itemId: config.emitter.itemId,
    sessionId,
    passed: true,
    expectedEvent: config.emitter.expectedEvent,
    observedDataLayer: await readDataLayer(page),
  };

  let receiverResult: QASuiteResult;
  try {
    await waitForDataLayerEvent(
      page,
      buildDataLayerMatcher(config.receiver.expectedEvent, config.receiver.eventConfig),
      defaultTimeoutMs
    );
    receiverResult = {
      itemId: config.receiver.itemId,
      sessionId,
      passed: true,
      expectedEvent: config.receiver.expectedEvent,
      observedDataLayer: await readDataLayer(page),
    };
  } catch (error) {
    receiverResult = {
      itemId: config.receiver.itemId,
      sessionId,
      passed: false,
      expectedEvent: config.receiver.expectedEvent,
      observedDataLayer: await readDataLayer(page).catch(() => []),
      error: error instanceof Error ? error.message : 'error desconocido durante el QA',
    };
  }

  log.info(
    { emitterItemId: config.emitter.itemId, receiverItemId: config.receiver.itemId },
    'QA cruzado entre 2 contenedores completado'
  );
  /**
   * Aplica a un lado del QA cruzado las MISMAS validaciones que el camino de un
   * item (`finalize`): contrato por plataforma y forma del payload contra el
   * EventConfig. Sin esto, el cruzado podía aprobar con el contrato incumplido o
   * con el evento mal formado (auditoría 2026-09-19).
   */
  const aplicarValidaciones = async (resultado: QASuiteResult, item: QaSuiteItem): Promise<QASuiteResult> => {
    await settleNetwork();
    const tracking = analyzeTrackingRequests(
      networkCalls.map((call) => ({
        url: call.url,
        method: call.method,
        body: call.body,
        resourceType: call.resourceType,
        aborted: abortedUrls.has(call.url),
      })),
      { firstPartyHost: hostnameOf(config.baseUrl) }
    );
    const enriched: QASuiteResult = { ...resultado, tracking };
    const problemas: string[] = [];
    const expectations = item.platformExpectations ?? [];
    if (expectations.length > 0) {
      problemas.push(...checkPlatformExpectations(tracking.hits, expectations));
    }
    if (item.validatePayload) {
      const shape = describePayloadProblem(enriched.observedDataLayer ?? [], item);
      if (shape?.problem) problemas.push(shape.problem);
    }
    if (problemas.length === 0) return enriched;
    const detalle = `Contrato por plataforma: ${problemas.join('; ')}`;
    return enriched.passed
      ? { ...enriched, passed: false, error: detalle }
      : { ...enriched, error: `${enriched.error ?? ''} | ${detalle}`.trim() };
  };

  return [
    await aplicarValidaciones(emitterResult, config.emitter),
    await aplicarValidaciones(receiverResult, config.receiver),
  ];
}
