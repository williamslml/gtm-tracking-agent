/**
 * Intercepta la petición a googletagmanager.com/gtm.js y le agrega
 * gtm_auth + gtm_preview del environment de QA — en vez de confiar
 * en que el sitio propague esos parámetros por su cuenta.
 * Ver ARCHITECTURE.md para el porqué (SPAs, CDNs, Shopify Custom Pixel)
 * y el snippet de referencia con page.route().
 *
 * Multi-contenedor (ARCHITECTURE.md 12.3): si se pasa `containerConfigs`,
 * el contenedor se identifica por el parámetro `id` de la propia URL del
 * script y cada uno recibe su propio gtm_auth/gtm_preview; si no, se usa
 * la config única pasada por defecto.
 */
import type { Route } from 'playwright';
import type { ContainerQaConfig } from './types.js';

const GTM_SCRIPT_PATTERN = '**://www.googletagmanager.com/gtm.js*';

export function buildGtmRouteHandler(
  defaultConfig: ContainerQaConfig,
  containerConfigs?: Record<string, ContainerQaConfig>
): (route: Route) => Promise<void> {
  return async (route: Route) => {
    const url = new URL(route.request().url());
    const containerId = url.searchParams.get('id');
    const config = (containerId && containerConfigs?.[containerId]) || defaultConfig;

    url.searchParams.set('gtm_auth', config.authorizationCode);
    url.searchParams.set('gtm_preview', `env-${config.environmentId}`);
    url.searchParams.set('gtm_cookies_win', 'x');

    await route.continue({ url: url.toString() });
  };
}

export { GTM_SCRIPT_PATTERN };
