/** Comprueba en el navegador que el SDK cargue desde jsDelivr, con integridad y una sola vez. */
import { installGtmPreview } from './route-interceptor.js';
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import type { Page } from 'playwright';
import { pageError } from './external-block.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers, type BrowserLauncher } from './sessions.js';

const LOAD_TIMEOUT_MS = 12_000;

export type SdkCheckProblem = 'csp' | 'integrity' | 'duplicated' | 'version' | 'source' | 'not-loaded';

export interface SdkBrowserCheck {
  passed: boolean;
  problem: SdkCheckProblem | null;
  loadedVersion: string | null;
  detail: string;
}

export async function checkSdkInBrowser(
  config: {
    baseUrl: string;
    expected: { url: string; integrity: string; version: string };
    /** Entorno de QA; sin él se revisa lo publicado. */
    environment?: { authorizationCode: string; environmentId: string; containerPublicId: string };
  },
  { launchBrowser = defaultLauncher, signal }: { launchBrowser?: BrowserLauncher; signal?: AbortSignal } = {}
): Promise<SdkBrowserCheck> {
  const { expected } = config;
  const browser = await openBrowser(launchBrowser);
  let opened: Page | undefined;
  try {
    // Si se canceló mientras abría, nadie lo cerró todavía.
    signal?.throwIfAborted();
    const context = await newGuardedContext(browser);
    await installLiveTrafficGuard(context, []);
    const preview =
      config.environment &&
      (await installGtmPreview(context, null, { [config.environment.containerPublicId]: config.environment }));
    await context.addInitScript(() => {
      const blocked: string[] = [];
      Object.defineProperty(globalThis, '__sdkCheckBlocked', { value: blocked });
      document.addEventListener('securitypolicyviolation', (event) => blocked.push(event.blockedURI));
    });
    const page = (opened = await context.newPage());
    const messages: string[] = [];
    page.on('console', (message) => messages.push(message.text()));
    await gotoPublicUrl(page, config.baseUrl);
    await page
      .waitForFunction(
        () => Boolean((globalThis as { __trackingSdkVersion?: string }).__trackingSdkVersion),
        undefined,
        { timeout: LOAD_TIMEOUT_MS }
      )
      .catch(() => undefined);
    // Una segunda copia puede llegar después de la primera.
    await page.waitForTimeout(1_000);
    const seen = await page.evaluate(() => ({
      version: (globalThis as { __trackingSdkVersion?: string }).__trackingSdkVersion ?? null,
      blocked: (globalThis as unknown as { __sdkCheckBlocked: string[] }).__sdkCheckBlocked,
      scripts: [...document.querySelectorAll('script[src*="tracking-sdk"]')].map((script) => ({
        src: (script as HTMLScriptElement).src,
        integrity: (script as HTMLScriptElement).integrity,
      })),
    }));
    const result = (problem: SdkCheckProblem | null, detail: string): SdkBrowserCheck => ({
      passed: problem === null,
      problem,
      loadedVersion: seen.version,
      detail,
    });

    if (preview && preview.missing().length > 0) {
      return result(
        'not-loaded',
        'La página no cargó el contenedor desde www.googletagmanager.com, así que no se probó la versión nueva.'
      );
    }
    const own = seen.scripts.filter((script) => script.src === expected.url);
    if (seen.scripts.length > 1 || messages.some((text) => text.includes('carga duplicada ignorada'))) {
      return result('duplicated', 'El sitio carga el SDK más de una vez.');
    }
    if (!seen.version) {
      if (seen.blocked.some((uri) => expected.url.startsWith(uri) || uri.startsWith(new URL(expected.url).origin))) {
        return result(
          'csp',
          'La política de seguridad del sitio (CSP) bloquea jsDelivr. En este sitio conviene usar tags nativos de GTM.'
        );
      }
      if (messages.some((text) => /integrity/i.test(text) && text.includes('tracking-sdk'))) {
        return result('integrity', 'El navegador rechazó el archivo porque no coincide con el esperado.');
      }
      return result(
        'not-loaded',
        own.length > 0
          ? 'El tag se activó, pero el SDK no terminó de cargar.'
          : 'El tag del SDK no se activó en esta página.'
      );
    }
    if (own.length === 0) return result('source', 'El SDK activo carga desde otra dirección.');
    if (own[0]!.integrity !== expected.integrity)
      return result('integrity', 'El SDK carga sin la comprobación de integridad.');
    if (seen.version !== expected.version)
      return result('version', `Está activa la versión ${seen.version} y se esperaba la ${expected.version}.`);
    return result(null, `SDK ${seen.version} cargado una sola vez y con integridad.`);
  } catch (error) {
    throw pageError(error, opened);
  } finally {
    pendingBrowsers.delete(browser);
    await closeBrowser(browser);
  }
}
