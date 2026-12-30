/**
 * Intercepta la petición a googletagmanager.com/gtm.js y le agrega gtm_auth y gtm_preview del environment
 * de QA, en vez de confiar en que el sitio propague esos parámetros. Anota qué contenedores la recibieron:
 * si el sitio carga GTM desde otra dirección, corre lo publicado y la prueba no vale.
 */
import type { BrowserContext, Route } from 'playwright';
import { describeUnreachable, looksLikeExternalBlock } from './external-block.js';
import { PAGE_PROBLEMS_SEPARATOR } from './qa-checks.js';
import type { ContainerQaConfig, QASuiteResult } from './types.js';

export const isGtmScript = (url: URL) => url.hostname === 'www.googletagmanager.com' && url.pathname === '/gtm.js';
const ANY = '*';

/** Con `containerConfigs`, solo esos contenedores cambian: el código de uno no sirve para otro. */
export function buildGtmRouteHandler(
  config: ContainerQaConfig | null,
  containerConfigs: Record<string, ContainerQaConfig> | undefined,
  served: Set<string>
): (route: Route) => Promise<void> {
  return async (route: Route) => {
    const url = new URL(route.request().url());
    const containerId = url.searchParams.get('id') ?? '';
    const own = containerConfigs ? containerConfigs[containerId] : config;
    if (!own) return route.continue();

    url.searchParams.set('gtm_auth', own.authorizationCode);
    url.searchParams.set('gtm_preview', `env-${own.environmentId}`);
    url.searchParams.set('gtm_cookies_win', 'x');
    await route.continue({ url: url.toString() });
    // Pedirlo no basta: si la carga falla, la versión nueva no corrió.
    void route
      .request()
      .response()
      .then((response) => {
        if (response?.ok()) served.add(containerId);
      })
      .catch(() => undefined);
  };
}

export interface GtmPreview {
  /** Contenedores que debían probarse y no recibieron la vista previa. */
  missing(): string[];
  /** Una prueba que corrió sobre lo publicado no demuestra nada del cambio. */
  check(result: QASuiteResult, containerIds?: readonly string[]): QASuiteResult;
}

export const PREVIEW_NOT_SERVED = 'La vista previa no se aplicó';

export async function installGtmPreview(
  context: BrowserContext,
  config: ContainerQaConfig | null,
  containerConfigs?: Record<string, ContainerQaConfig>
): Promise<GtmPreview> {
  const served = new Set<string>();
  await context.route(isGtmScript, buildGtmRouteHandler(config, containerConfigs, served));
  const expected = containerConfigs ? Object.keys(containerConfigs) : [ANY];
  const missingOf = (ids: readonly string[]) => ids.filter((id) => (id === ANY ? served.size === 0 : !served.has(id)));
  return {
    missing: () => missingOf(expected),
    check: (result, ids = expected) => {
      const missing = missingOf(ids);
      const cause = result.passed ? '' : (result.error ?? '').split(PAGE_PROBLEMS_SEPARATOR)[0]!;
      // Si la página no abrió, esa es la causa.
      if (missing.length === 0 || looksLikeExternalBlock(cause) || describeUnreachable(cause)) return result;
      const names = missing.map((id) => (id === ANY ? 'el contenedor' : id)).join(' ni ');
      const reason = `${PREVIEW_NOT_SERVED}: la página no cargó ${names} desde www.googletagmanager.com, así que no se probó la versión nueva.`;
      return {
        ...result,
        passed: false,
        error: result.passed || !result.error ? reason : `${reason} | ${result.error}`,
      };
    },
  };
}
