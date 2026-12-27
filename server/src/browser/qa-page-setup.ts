/**
 * Preparación del contexto y la página de un item del QA: hooks de JS, captura de errores y retraso de navegación.
 */
import type { BrowserContext, Page } from 'playwright';
import { installQaJsHooks } from '../tracking/js-hooks.js';
import { rememberDataLayerOnLeave } from './datalayer.js';

/**
 * Hooks de JS en el main world: los eventos de los SDK se capturan aunque el hit de red no salga o su
 * cuerpo quede ilegible (ver tracking/js-hooks.ts).
 *
 * El shim va primero porque `installQaJsHooks.toString()` (Playwright serializa la función) arrastra los
 * helpers que inyecta esbuild (`__name`), que no existen en la página. La función tiene que ser
 * autocontenida: una constante del módulo usada desde adentro falla con `ReferenceError` en cada captura.
 *
 * `QA_JS_HOOKS=false` los apaga, para diagnosticar si un píxel se comporta distinto con ellos.
 */
export async function installQaJsHooksIfEnabled(context: BrowserContext): Promise<void> {
  if (process.env.QA_JS_HOOKS === 'false') return;
  await context.addInitScript({
    content:
      'globalThis.__name ||= function (fn) { return fn; };' +
      'globalThis.__spreadArray ||= function (a, b) { return a.concat(b); };',
  });
  await context.addInitScript(installQaJsHooks);
}

/**
 * Errores de JS y requests fallidos: un tag que revienta (TypeError) o un
 * request bloqueado se verían como un timeout genérico, sin decir por qué.
 */
export function collectPageProblems(
  page: Page,
  pageErrors: string[],
  failedRequests: string[],
  abortedUrls: Set<string>
): void {
  page.on('pageerror', (error: Error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  page.on('requestfailed', (request) => {
    const url = request.url();
    failedRequests.push(`${request.method()} ${url} (${request.failure()?.errorText ?? 'sin detalle'})`);
    // El cuerpo de un request abortado no es legible (ver tracking/payload.ts).
    abortedUrls.add(url);
  });
}

/**
 * Los tags de conversión se disparan en un tick POSTERIOR al click, y si el
 * click NAVEGA, Chromium descarga la página antes de que alcancen a emitir su
 * hit (GA4, LinkedIn y TikTok pueden quedar sin hit de conversión). En el QA la navegación se RETRASA (no se bloquea: bloquearla
 * rompe la SPA con un error de JS y un timeout del SDK) para darle tiempo a los
 * tags. Se retrasa solo a partir de la SEGUNDA navegación: la primera es el
 * `page.goto` inicial. `QA_NAV_DELAY_MS=0` lo apaga.
 *
 * También guarda el dataLayer de la página que se deja (ver `rememberDataLayerOnLeave`).
 *
 * Se tiene que registrar ANTES del route de GTM: en Playwright gana el último
 * route registrado, así que el de GTM sigue teniendo prioridad para `gtm.js`.
 */
export async function installNavigationDelay(context: BrowserContext, page: Page): Promise<void> {
  const retrasoNavegacion = Number(process.env.QA_NAV_DELAY_MS ?? 1500);
  await rememberDataLayerOnLeave(context, page);
  if (!(retrasoNavegacion > 0)) return;
  let navegaciones = 0;
  await context.route('**/*', async (route) => {
    const request = route.request();
    const esNavegacionPrincipal = request.isNavigationRequest() && request.frame() === page.mainFrame();
    if (esNavegacionPrincipal && ++navegaciones > 1) {
      await new Promise((resolve) => setTimeout(resolve, retrasoNavegacion));
    }
    // Sigue con las demás intercepciones: `continue` saltaría la guarda de tráfico.
    await route.fallback();
  });
}
