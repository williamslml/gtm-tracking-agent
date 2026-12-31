/** Mira si el sitio ya trae un SDK por su cuenta: en su código o desde un contenedor que el plugin no lee. */
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import type { Page } from 'playwright';
import { pageError } from './external-block.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers, type BrowserLauncher } from './sessions.js';

const LOAD_TIMEOUT_MS = 5_000;
const MAX_EVENTS = 20;

export interface SiteSdk {
  /** `same-sdk`: el mismo motor del plugin. `name-taken`: otra herramienta usa `window.tracker`. */
  state: 'same-sdk' | 'name-taken' | 'none';
  version: string | null;
  url: string | null;
  /** Eventos que la página manda sola a la capa de datos: pista de un SDK propio con otro formato. */
  dataLayerEvents: string[];
}

export async function detectSiteSdk(
  baseUrl: string,
  { launchBrowser = defaultLauncher, signal }: { launchBrowser?: BrowserLauncher; signal?: AbortSignal } = {}
): Promise<SiteSdk> {
  const browser = await openBrowser(launchBrowser);
  let opened: Page | undefined;
  try {
    signal?.throwIfAborted();
    const context = await newGuardedContext(browser);
    await installLiveTrafficGuard(context, []);
    const page = (opened = await context.newPage());
    await gotoPublicUrl(page, baseUrl);
    await page
      .waitForFunction(
        () => Boolean((globalThis as { __trackingSdkDispatcher?: unknown }).__trackingSdkDispatcher),
        undefined,
        { timeout: LOAD_TIMEOUT_MS }
      )
      .catch(() => undefined);
    const seen = await page.evaluate(() => {
      const scope = globalThis as unknown as Record<string, unknown>;
      const layer = Array.isArray(scope.dataLayer) ? (scope.dataLayer as unknown[]) : [];
      return {
        isSameSdk: Boolean(scope.__trackingSdkDispatcher),
        hasTracker: scope.tracker !== undefined && scope.tracker !== null,
        hasQueue: Array.isArray(scope.trackerQueue),
        version: typeof scope.__trackingSdkVersion === 'string' ? scope.__trackingSdkVersion : null,
        url: document.querySelector<HTMLScriptElement>('script[src*="tracking-sdk"]')?.src ?? null,
        events: layer
          .map((item) => (item as { event?: unknown } | null)?.event)
          .filter((event): event is string => typeof event === 'string'),
      };
    });
    // Con la cola de arranque y sin motor, el sitio intenta cargar este mismo SDK y no llegó: no es otra herramienta.
    const state = seen.isSameSdk ? 'same-sdk' : seen.hasTracker && !seen.hasQueue ? 'name-taken' : 'none';
    return {
      state,
      version: seen.version,
      url: seen.url,
      dataLayerEvents: [...new Set(seen.events)]
        .filter((event) => !event.startsWith('gtm.'))
        .slice(0, MAX_EVENTS)
        .map((event) => event.slice(0, 100)),
    };
  } catch (error) {
    throw pageError(error, opened);
  } finally {
    pendingBrowsers.delete(browser);
    await closeBrowser(browser);
  }
}
