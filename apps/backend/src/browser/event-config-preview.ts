/**
 * Preview de un EventConfig contra la página real con el SDK publicado, sin tocar GTM (ARCHITECTURE.md 7.7).
 */
import { randomUUID } from 'node:crypto';
import { type Browser } from 'playwright';
import { buildDataLayerMatcher, readDataLayer, waitForDataLayerEvent } from './datalayer.js';
import { describeEventConfigProblem } from './event-config.js';
import type { EventConfigPreviewConfig, NetworkCall, QASuiteResult } from './types.js';
import { childLogger } from '../lib/logger.js';
import { bundledSdkSource } from './bundled-sdk.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { captureNetwork } from './network-capture.js';
import { sessions, pendingBrowsers, evictStaleSessions, ensureEvictionTimerStarted, releaseSession, type BrowserLauncher, defaultLauncher } from './sessions.js';
import { performInteraction, waitForTrackerRegistration, waitForTrackerEngine } from './qa-interactions.js';

export const log = childLogger('browser.runner');

/**
 * Preview 1 (ARCHITECTURE.md 7.7) — valida un `EventConfig` contra la
 * página real, sin tocar GTM para nada: `page.goto` + inyecta el SDK que
 * trae la app (`sdk/tracking-sdk.js`, como contenido: no hay SDK central y el
 * preview no depende de la red ni del Worker de ningún espacio; valida el
 * `EventConfig`, no cambios al motor) + llama
 * `window.tracker.registerEvent(eventConfig)` + reusa exactamente la misma
 * lógica de interacción/espera que `runQaSuite` (`performInteraction`,
 * `waitForDataLayerEvent`, `readDataLayer`). A propósito NUNCA llama a
 * `context.route(GTM_SCRIPT_PATTERN, ...)` — ese es el único pedazo de
 * `runQaSuite` específico de GTM, y este preview es justo lo contrario:
 * confirmar que el script/selector/parámetros funcionan de verdad ANTES de
 * gastar un ciclo de versión+Environment de GTM.
 */
export async function runEventConfigPreview(
  config: EventConfigPreviewConfig,
  launchBrowser: BrowserLauncher = defaultLauncher
): Promise<QASuiteResult> {
  ensureEvictionTimerStarted();
  evictStaleSessions();
  const defaultTimeoutMs = Number(process.env.QA_TARGET_TIMEOUT_MS ?? 5000);

  // Falla antes de abrir el navegador si el SDK de la app no se encuentra.
  const sdkSource = bundledSdkSource();

  // Protección SSRF (ver lib/ssrf-guard.ts): rechaza el baseUrl ANTES de tocar
  // Playwright para nada. Los `goto` posteriores y las redirecciones los cubre
  // navigation-guard.ts.
  await assertPublicHttpUrl(config.baseUrl);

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

  const result = await (async (): Promise<QASuiteResult> => {
    let browser: Browser | undefined;
    try {
      browser = await launchBrowser();
      pendingBrowsers.set(browser, Date.now());
      const context = await newGuardedContext(browser);
      const page = await context.newPage();
      const networkCalls: NetworkCall[] = [];

      const settleNetwork = await captureNetwork(context, page, networkCalls, sessionId);

      sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
      pendingBrowsers.delete(browser);

      try {
        // A diferencia de runQaSuite (donde el SDK y el EventConfig vienen
        // del contenedor de GTM en cada carga), acá el EventConfig lo inyecta
        // este mismo preview: si las interactions incluyen un `goto` (es lo
        // habitual — el chat arma [goto, click]), la navegación recarga la
        // página, se pierde el registerEvent anterior y el click no dispara
        // nada. Por eso se reinstala + re-registra después de cada `goto`.
        const installAndRegister = async (): Promise<void> => {
          await page.addScriptTag({ content: sdkSource });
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
          }, config.eventConfig);
          // Y recién ahí se confirma que ESE registro quedó hecho.
          await waitForTrackerRegistration(page, config.eventConfig, defaultTimeoutMs);
        };

        await gotoPublicUrl(page, config.baseUrl);
        await installAndRegister();

        for (const interaction of config.interactions) {
          await performInteraction(page, interaction);
          if (interaction.type === 'goto') {
            await installAndRegister();
          }
        }
        await waitForDataLayerEvent(
          page,
          buildDataLayerMatcher(config.expectedEvent, config.eventConfig),
          defaultTimeoutMs
        );

        await settleNetwork();
        return {
          itemId: 'event-config-preview',
          sessionId,
          passed: true,
          expectedEvent: config.expectedEvent,
          observedDataLayer: await readDataLayer(page),
        };
      } catch (error) {
        return {
          itemId: 'event-config-preview',
          sessionId,
          passed: false,
          expectedEvent: config.expectedEvent,
          observedDataLayer: await readDataLayer(page).catch(() => []),
          error: error instanceof Error ? error.message : 'error desconocido durante el preview',
        };
      }
    } catch (error) {
      // Fallo ANTES de tener una página (ej. Playwright no pudo arrancar el
      // browser) — antes esto salía como una excepción cruda sin capturar;
      // ahora es un resultado explícito, igual de accionable que cualquier
      // otro passed:false.
      return {
        itemId: 'event-config-preview',
        sessionId,
        passed: false,
        expectedEvent: config.expectedEvent,
        observedDataLayer: [],
        error:
          error instanceof Error
            ? `No se pudo iniciar la sesión de navegador: ${error.message}`
            : 'No se pudo iniciar la sesión de navegador.',
      };
    }
  })();

  releaseSession(sessionId);

  // Pedido explícito del usuario (2026-09-16, mismo hallazgo que
  // find_element.result más arriba): sin esto, un passed:false solo se veía
  // en la explicación en lenguaje simple que arma el modelo para el
  // usuario, que puede estar equivocada. Nunca loguea observedDataLayer
  // completo (podría tener datos reales del sitio del cliente) — solo el
  // resultado y, si falló, el motivo técnico corto.
  log.info(
    { event: 'preview_event_config.result', sessionId, passed: result.passed, error: result.error },
    'browser_preview_event_config completado'
  );
  return result;
}
