/** Prueba de un EventConfig contra la página real con el SDK que trae el plugin, sin tocar GTM. */
import { randomUUID } from 'node:crypto';
import { type Browser, type Page } from 'playwright';
import { buildDataLayerMatcher, readDataLayer, waitForDataLayerEvent } from './datalayer.js';
import { describeEventConfigProblem } from './event-config.js';
import { isolatePreview } from './preview-isolation.js';
import type { EventConfigPreviewConfig, NetworkCall, QASuiteResult } from './types.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { bundledSdkSource } from './bundled-sdk.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { pageError } from './external-block.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import { captureNetwork } from './network-capture.js';
import { installNavigationDelay } from './qa-page-setup.js';
import { recordEndpoints } from './endpoint-shape.js';
import { applyResponseSimulation, assertSimulationRules } from './response-simulator.js';
import {
  sessions,
  openBrowser,
  pendingBrowsers,
  evictStaleSessions,
  ensureEvictionTimerStarted,
  releaseSession,
  type BrowserLauncher,
  defaultLauncher,
} from './sessions.js';
import {
  leaveLastField,
  performInteraction,
  waitForTrackerRegistration,
  waitForTrackerEngine,
} from './qa-interactions.js';

export const log = childLogger('browser.runner');

/** Lo que el SDK anotó de cada decisión. Vacío si la página ya no responde. */
async function readSdkTrace(page: Page): Promise<NonNullable<QASuiteResult['sdkTrace']>> {
  return page
    .evaluate(() => {
      const tracker = (
        globalThis as unknown as {
          tracker?: { getTrace?: () => Array<{ id: string; reason: string; detail: unknown }> };
        }
      ).tracker;
      return (tracker?.getTrace?.() ?? []).map(({ id, reason, detail }) => ({
        id: String(id).slice(0, 200),
        reason: String(reason).slice(0, 40),
        detail: typeof detail === 'number' ? detail : null,
      }));
    })
    .catch(() => []);
}

/**
 * Valida un `EventConfig` contra la página real, sin tocar GTM: `page.goto`, inyecta el SDK que trae el
 * plugin (`sdk/tracking-sdk.js`, como contenido, sin depender de la red), llama a
 * `window.tracker.registerEvent(eventConfig)` y usa la misma interacción y espera que `runQaSuite`
 * (`performInteraction`, `waitForDataLayerEvent`, `readDataLayer`). A propósito NUNCA llama a
 * `installGtmPreview`: confirma que el selector y los parámetros funcionan ANTES de
 * gastar un ciclo de versión y environment de GTM. Solo cuenta lo que produce ese registro (`preview-isolation.ts`).
 */
export async function runEventConfigPreview(
  config: EventConfigPreviewConfig,
  launchBrowser: BrowserLauncher = defaultLauncher
): Promise<QASuiteResult> {
  ensureEvictionTimerStarted();
  evictStaleSessions();
  const defaultTimeoutMs = Number(process.env.QA_TARGET_TIMEOUT_MS ?? 5000);

  // Falla antes de abrir el navegador si no se encuentra el SDK del plugin.
  const sdkSource = bundledSdkSource();

  // Protección SSRF (ver lib/ssrf-guard.ts): rechaza el baseUrl ANTES de tocar
  // Playwright para nada. Los `goto` posteriores y las redirecciones los cubre
  // navigation-guard.ts.
  await assertPublicHttpUrl(config.baseUrl);
  assertSimulationRules(config.simulate ?? []);

  const sessionId = randomUUID();

  // Validación del EventConfig ANTES de arrancar el browser: un config
  // incompleto (sin selector, sin name...) hacía que el SDK no disparara
  // nunca y el único error visible fuera un timeout de Playwright — el
  // modelo lo reportaba como "un problema técnico" en vez de corregir el
  // config. Ver browser/event-config.ts.
  const eventConfigProblem = describeEventConfigProblem(config.eventConfig);
  if (eventConfigProblem) {
    return {
      itemId: 'event-config-preview',
      sessionId,
      passed: false,
      expectedEvent: config.expectedEvent,
      observedDataLayer: [],
      error: eventConfigProblem,
    };
  }

  const isolation = isolatePreview(config.eventConfig, config.expectedEvent);

  const result = await (async (): Promise<QASuiteResult> => {
    let browser: Browser | undefined;
    try {
      browser = await openBrowser(launchBrowser);
      const context = await newGuardedContext(browser);
      const page = await context.newPage();
      const networkCalls: NetworkCall[] = [];

      const settleNetwork = await captureNetwork(context, page, networkCalls, sessionId);
      // Si la acción cambia de página, el evento se pierde con la anterior antes de poder leerlo.
      await installNavigationDelay(context, page);
      await installLiveTrafficGuard(context, networkCalls, { blockSiteWrites: false });
      // Si el sitio ya carga una versión publicada del SDK, gana la primera que llega y la prueba
      // mediría con esa, que puede no conocer lo que se quiere probar. Se deja pasar solo la del plugin.
      await context.route(/\/tracking-sdk(\.min)?\.js(\?.*)?$/, (route) => route.abort());

      sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true, isolation });
      pendingBrowsers.delete(browser);

      // Al final: así gana a las demás intercepciones.
      const simulation = await applyResponseSimulation(page, config.simulate ?? []);
      const endpoints = recordEndpoints(page, (request) => {
        const simulated = simulation.outcomeOf(request);
        return simulated ? { simulated } : {};
      });

      try {
        // A diferencia de runQaSuite, donde el SDK y el EventConfig vienen del contenedor en cada carga, aquí
        // los inyecta esta prueba. Un `goto` entre las interacciones recarga la página y borra el
        // registerEvent anterior, así que se reinstala y se registra otra vez después de cada uno.
        const installAndRegister = async (): Promise<void> => {
          // No como `<script>`: la política de contenido del sitio puede bloquear uno en línea.
          await page.evaluate(sdkSource);
          // Se espera al ENGINE, no a que `registerEvent` exista: el buzón de
          // arranque del tag del SDK (ver sdk/README.md) expone `registerEvent`
          // desde Init, así que esperar por él dejaría interactuar antes de que
          // el engine tenga listeners (el evento se perdería, mismo falso
          // negativo que se evita en el QA). `_events` es señal del engine.
          await waitForTrackerEngine(page, defaultTimeoutMs);
          await page.evaluate((eventConfig) => {
            (globalThis as unknown as { tracker: { registerEvent: (c: unknown) => void } }).tracker.registerEvent(
              eventConfig
            );
          }, isolation.eventConfig);
          // Y recién ahí se confirma que ESE registro quedó hecho.
          await waitForTrackerRegistration(page, isolation.eventConfig, defaultTimeoutMs);
        };

        await gotoPublicUrl(page, config.baseUrl);
        await installAndRegister();

        for (const interaction of config.interactions) {
          await performInteraction(page, interaction);
          if (interaction.type === 'goto') {
            await installAndRegister();
          }
        }
        await leaveLastField(page, config.interactions);
        await waitForDataLayerEvent(
          page,
          buildDataLayerMatcher(isolation.expectedEvent, isolation.eventConfig),
          defaultTimeoutMs
        );

        await settleNetwork();
        return {
          itemId: 'event-config-preview',
          sessionId,
          passed: true,
          expectedEvent: config.expectedEvent,
          requests: await endpoints.read(),
          observedDataLayer: isolation.dataLayer(await readDataLayer(page)),
        };
      } catch (error) {
        const observed = await readDataLayer(page).catch(() => []);
        const trace = ((await readSdkTrace(page)) ?? []).filter(({ id }) => isolation.owns(id)).slice(-30);
        const cause = pageError(error, page);
        const message = cause instanceof Error ? cause.message : 'error desconocido durante el preview';
        const siteNote = observed.some(isolation.isFromSite)
          ? ' Ojo: el sitio ya envía un evento con ese nombre por su cuenta; no cuenta para esta prueba.'
          : '';
        return {
          itemId: 'event-config-preview',
          sessionId,
          passed: false,
          expectedEvent: config.expectedEvent,
          requests: await endpoints.read().catch(() => []),
          observedDataLayer: isolation.dataLayer(observed),
          sdkTrace: isolation.restore(trace),
          error: `${isolation.restore(message)}${siteNote}`,
        };
      }
    } catch (error) {
      log.error({ err: error, sessionId }, 'no se pudo iniciar el navegador de la prueba');
      // Fallo ANTES de tener una página (ej. Playwright no pudo arrancar el
      // browser): se devuelve como un resultado más, no como excepción.
      return {
        itemId: 'event-config-preview',
        sessionId,
        passed: false,
        expectedEvent: config.expectedEvent,
        observedDataLayer: [],
        error:
          // El detalle de Playwright trae rutas del equipo y no ayuda: queda en el registro.
          error instanceof AppError
            ? error.message
            : 'No se pudo iniciar la sesión de navegador. Cierra las ventanas que no uses y vuelve a intentarlo.',
      };
    }
  })();

  releaseSession(sessionId);

  // Deja en el registro el resultado y el motivo técnico, sin depender de cómo lo explique el modelo.
  // Nunca incluye observedDataLayer, que puede traer datos del sitio.
  log.info(
    { event: 'preview_event_config.result', sessionId, passed: result.passed, error: result.error },
    'browser_preview_event_config completado'
  );
  return result;
}
