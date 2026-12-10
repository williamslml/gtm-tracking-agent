/**
 * Cierre de un item del QA de navegador: detección por red, hooks de JS y contrato por plataforma.
 */
import type { Page } from 'playwright';
import { toSnakeCase } from './datalayer.js';
import type { NetworkCall, QaSuiteItem, QASuiteResult } from './types.js';
import { releaseSession } from './sessions.js';
import { analyzeTrackingRequests } from '../tracking/registry.js';
import { QA_JS_HOOKS_KEY, type QaJsCall } from '../tracking/js-hooks.js';
import { checkPlatformExpectations } from '../tracking/expectations.js';
import { hostnameOf } from '../tracking/providers/shared.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('browser.runner');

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
}

/**
 * Cierra la corrida del item: corre la **detección por red** sobre lo capturado
 * y, si el item tiene `platformExpectations`, las evalúa contra los hits
 * normalizados (en vez de contra fragmentos escritos a mano).
 */
export async function finalizeQaItem(run: QaItemRun, result: QASuiteResult): Promise<QASuiteResult> {
  const { page, item, sessionId, networkCalls, abortedUrls, settleNetwork } = run;
  releaseSession(sessionId);

  /**
   * Gracia + re-disparo determinista del evento del item.
   *
   * Los tags de plataforma emiten su hit unos cientos de ms después del evento,
   * y un click que NAVEGA aborta los beacons en vuelo. Si el contrato por
   * plataforma no se cumple, se empuja el MISMO payload que empuja el SDK
   * (`custom.track`/`ecommerce.track` + `event_name` en snake_case + los
   * parámetros del EventConfig, ver `datalayer.ts`) y se vuelve a medir. Sólo en
   * ese caso: si el primer intento alcanzó, no hay duplicados (importante para
   * `expectHits`).
   */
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
  const analizarCon = (hooks: unknown) =>
    analyzeTrackingRequests(
      networkCalls.map((call) => ({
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
  if (expectativasContrato.length > 0 && item.eventConfig) {
    const previo = await analizarAhora();
    if (checkPlatformExpectations(previo.hits, expectativasContrato).length > 0) {
      const configEvento = item.eventConfig as {
        name?: unknown;
        eventType?: unknown;
        parameters?: Array<{ name?: unknown; value?: unknown }>;
      };
      const nombre = typeof configEvento.name === 'string' ? toSnakeCase(configEvento.name) : '';
      if (nombre) {
        const parametros: Record<string, unknown> = {};
        for (const parametro of configEvento.parameters ?? []) {
          if (typeof parametro?.name === 'string' && parametro.name) {
            parametros[parametro.name] = parametro.value;
          }
        }
        // El re-disparo tiene que caer en la página YA navegada: si se empuja
        // mientras la navegación está en vuelo, el evento se va con el
        // documento viejo. Por eso se espera a que asiente (defensivo: con una
        // página falsa de tests no existe `waitForLoadState`) y se reintenta.
        try {
          await page.waitForLoadState('domcontentloaded', { timeout: 5000 });
        } catch {
          // La página puede no exponerlo (tests) o no asentar a tiempo: se sigue.
        }
        for (let intento = 1; intento <= 2; intento += 1) {
          await page
            .evaluate(
              ({ event, eventName, extra }) => {
                const w = globalThis as unknown as { dataLayer?: unknown[] };
                w.dataLayer = w.dataLayer ?? [];
                w.dataLayer.push({ event, event_name: eventName, event_id: 'qa-retry', ...extra });
              },
              {
                event: configEvento.eventType === 'ecommerce' ? 'ecommerce.track' : 'custom.track',
                eventName: nombre,
                extra: parametros,
              }
            )
            .catch((error) => {
              // No se traga el error: si el push no se pudo inyectar, el
              // contrato va a quedar incumplido y hay que poder ver por qué.
              log.warn({ err: error, sessionId, itemId: item.itemId }, 'no se pudo re-disparar el evento del item');
            });
          log.info(
            { sessionId, itemId: item.itemId, evento: nombre, intento },
            'contrato por plataforma sin cumplir: se re-dispara el evento del item'
          );
          await page.waitForTimeout(Number(process.env.QA_TRACKING_GRACE_MS ?? 1500));
          const tras = await analizarAhora();
          if (checkPlatformExpectations(tras.hits, expectativasContrato).length === 0) break;
        }
      }
    }
  }

  // Segunda fuente de evidencia: las llamadas a los SDK capturadas en la
  // página (ver `tracking/js-hooks.ts`). Si la página ya se cerró, no hay
  // hooks y se sigue con la red.
  const jsCalls = await leerHooks();
  await settleNetwork();
  const tracking = analizarCon(jsCalls);
  const enriched: QASuiteResult = { ...result, tracking };
  const expectations = item.platformExpectations ?? [];
  if (expectations.length === 0) return enriched;
  const problems = checkPlatformExpectations(tracking.hits, expectations);
  if (problems.length === 0) return enriched;
  const detalle = `Contrato por plataforma: ${problems.join('; ')}`;
  return enriched.passed
    ? { ...enriched, passed: false, error: detalle }
    : { ...enriched, error: `${enriched.error ?? ''} | ${detalle}`.trim() };
}
