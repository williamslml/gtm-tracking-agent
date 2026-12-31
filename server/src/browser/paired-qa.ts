/**
 * QA cruzado entre dos contenedores: emisor y receptor comparten una sola sesión de navegador.
 */
import { randomUUID } from 'node:crypto';
import { installGtmPreview } from './route-interceptor.js';
import { buildDataLayerMatcher, matchesDataLayerEntry, readDataLayer, waitForDataLayerEvent } from './datalayer.js';
import type { DataLayerEvent, NetworkCall, PairedQaSuiteConfig, QaSuiteItem, QASuiteResult } from './types.js';
import { childLogger } from '../lib/logger.js';
import { describeUnreachable, looksLikeExternalBlock } from './external-block.js';
import { hasStopped, PAGE_STOPPED } from './responsiveness.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { installLiveTrafficGuard, withoutGuardFailures } from './live-traffic-guard.js';
import { contextOptionsFor } from './page-conditions.js';
import { captureNetwork } from './network-capture.js';
import {
  sessions,
  pendingBrowsers,
  evictStaleSessions,
  ensureEvictionTimerStarted,
  openBrowser,
  releaseSession,
  type BrowserLauncher,
  defaultLauncher,
} from './sessions.js';
import {
  describePageProblems,
  describePayloadProblem,
  hasNetworkContract,
  isUserAction,
  waitForPageQuiet,
  NOTHING_TO_VALIDATE,
  PAGE_PROBLEMS_SEPARATOR,
} from './qa-checks.js';
import { runNetworkSmoke } from './qa-network-smoke.js';
import { runInteractionsWithSdkReady, waitForLateHits } from './qa-interactions.js';
import { installSdkWatch } from './sdk-watch.js';
import { attributionProblem } from './attribution.js';
import { finalizeQaItem } from './qa-finalize.js';
import { watchQaEvidence, type QaItemSetup } from './qa-evidence.js';
import { collectPageProblems, installNavigationDelay, installQaJsHooksIfEnabled } from './qa-page-setup.js';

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
  const browser = await openBrowser(launchBrowser);
  // Los dos lados comparten la página: el equipo, la acción y la captura son del emisor.
  const context = await newGuardedContext(browser, contextOptionsFor((config.emitter as QaItemSetup).viewport));
  await installQaJsHooksIfEnabled(context);
  await installSdkWatch(context);
  const page = await context.newPage();
  const networkCalls: NetworkCall[] = [];
  const settleNetwork = await captureNetwork(context, page, networkCalls, sessionId);
  await installNavigationDelay(context, page);
  const liveTraffic = await installLiveTrafficGuard(context, networkCalls, { blockSiteWrites: false });
  // Igual que en la prueba de un solo elemento: un envío cancelado no tiene cuerpo legible.
  const abortedUrls = new Set<string>();
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  collectPageProblems(page, pageErrors, failedRequests, abortedUrls);

  const preview = await installGtmPreview(context, null, config.containerConfigs);

  // Cada lado puede simular lo suyo.
  const emitterSetup: QaSuiteItem & QaItemSetup = config.emitter;
  const receiverSetup: QaSuiteItem & QaItemSetup = config.receiver;
  const evidence = await watchQaEvidence(
    page,
    { ...emitterSetup, simulate: [...(emitterSetup.simulate ?? []), ...(receiverSetup.simulate ?? [])] },
    config.baseUrl,
    true
  );

  sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
  pendingBrowsers.delete(browser);

  const withSent = (result: QASuiteResult): QASuiteResult => ({
    ...result,
    pageErrors: withoutGuardFailures(pageErrors),
    failedRequests: withoutGuardFailures(failedRequests),
    sentToSite: liveTraffic.sentToSite,
    ...(hasStopped(page) ? { passed: false, error: PAGE_STOPPED } : {}),
  });

  /** Lo que falló en la página, para explicar por qué no llegó el evento. */
  const problemsOf = (item: QaSuiteItem) =>
    describePageProblems(withoutGuardFailures(pageErrors), withoutGuardFailures(failedRequests), item);

  function failBoth(reason: string, observedDataLayer: DataLayerEvent[] = []): [QASuiteResult, QASuiteResult] {
    const cause = reason.split(PAGE_PROBLEMS_SEPARATOR)[0]!;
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
        // Si la página no abrió, la causa es la misma para los dos.
        error:
          looksLikeExternalBlock(cause) || describeUnreachable(cause)
            ? cause
            : 'El constructor nunca envió el evento esperado. Revisa el resultado de su tag para ver el detalle.',
      },
    ];
  }

  let actedAt: number | undefined;
  try {
    await gotoPublicUrl(page, config.baseUrl);
    // Mismo motivo que en runQaSuite (ver `runInteractionsWithSdkReady`): el
    // QA no interactúa antes de que el registro del emisor exista.
    await runInteractionsWithSdkReady(
      page,
      config.emitter,
      config.emitter.interactions,
      defaultTimeoutMs,
      async (interaction, index) => {
        if (interaction.type !== 'goto') liveTraffic.isActing = true;
        await evidence.beforeInteraction(interaction, index);
        if (isUserAction(interaction) && actedAt === undefined) {
          await waitForPageQuiet(page);
          actedAt = Date.now();
        }
      }
    );
    await waitForDataLayerEvent(
      page,
      buildDataLayerMatcher(config.emitter.expectedEvent, config.emitter.eventConfig),
      defaultTimeoutMs
    );
    const foreign = await attributionProblem(
      page,
      config.emitter.eventConfig,
      config.emitter.expectedEvent,
      defaultTimeoutMs
    );
    if (foreign) throw new Error(foreign);
  } catch (error) {
    const observedDataLayer = await readDataLayer(page).catch(() => []);
    const [emitter, receiver] = failBoth(
      `${error instanceof Error ? error.message : 'error desconocido durante el QA'}${problemsOf(config.emitter)}`,
      observedDataLayer
    );
    return [withSent(preview.check(emitter)), withSent(preview.check(receiver))];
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
    const receiverMatcher = buildDataLayerMatcher(config.receiver.expectedEvent, config.receiver.eventConfig);
    // Un tag que solo envía a una plataforma no espera un evento propio: lo decide su envío, más abajo.
    if (receiverMatcher) await waitForDataLayerEvent(page, receiverMatcher, defaultTimeoutMs);
    else if (!hasNetworkContract(config.receiver)) throw new Error(NOTHING_TO_VALIDATE);
    // El receptor reacciona al envío del emisor, ya atribuido; solo un evento distinto es suyo.
    const matcherOf = (item: QaSuiteItem) =>
      JSON.stringify(buildDataLayerMatcher(item.expectedEvent, item.eventConfig));
    if (matcherOf(config.receiver) !== matcherOf(config.emitter)) {
      const foreign = await attributionProblem(
        page,
        config.receiver.eventConfig,
        config.receiver.expectedEvent,
        defaultTimeoutMs
      );
      if (foreign) throw new Error(foreign);
    }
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
      error: `${error instanceof Error ? error.message : 'error desconocido durante el QA'}${problemsOf(config.receiver)}`,
    };
  }

  log.info(
    { emitterItemId: config.emitter.itemId, receiverItemId: config.receiver.itemId },
    'QA cruzado entre 2 contenedores completado'
  );
  // Las mismas validaciones que la prueba de un solo elemento: contrato por plataforma, con su espera, y forma del payload.
  const aplicarValidaciones = async (resultado: QASuiteResult, item: QaSuiteItem): Promise<QASuiteResult> => {
    const enriched = await finalizeQaItem(
      { page, item, sessionId, baseUrl: config.baseUrl, networkCalls, abortedUrls, settleNetwork, actedAt },
      resultado
    );
    const problemas: string[] = [];
    if ((item.networkMatch?.length ?? 0) > 0 || (item.networkMatchAll?.length ?? 0) > 0) {
      await runNetworkSmoke(
        page,
        { ...item, interactions: [], expectHits: undefined },
        networkCalls,
        defaultTimeoutMs
      ).catch((error: unknown) => {
        problemas.push(error instanceof Error ? error.message : 'no se vio el envío esperado');
      });
    }
    if (item.expectHits !== undefined && item.expectedEvent) {
      await waitForLateHits(page);
      const observed = await readDataLayer(page).catch(() => enriched.observedDataLayer ?? []);
      const count = observed.filter((entry) =>
        matchesDataLayerEntry(entry, item.expectedEvent, item.eventConfig)
      ).length;
      if (count !== item.expectHits)
        problemas.push(`se esperaban ${item.expectHits} evento(s) "${item.expectedEvent}" y llegaron ${count}`);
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
    withSent(await evidence.finish(preview.check(await aplicarValidaciones(emitterResult, config.emitter)))),
    withSent(await evidence.finish(preview.check(await aplicarValidaciones(receiverResult, config.receiver)))),
  ];
}
