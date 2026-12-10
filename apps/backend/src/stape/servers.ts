/** Servidores MCP de Stape. La dirección es configurable porque pueden cambiarla. */
export type StapeServer = 'gtm' | 'ga4';

export const STAPE_SERVERS: readonly StapeServer[] = ['gtm', 'ga4'];

const DEFAULT_URLS: Record<StapeServer, string> = {
  gtm: 'https://gtm-mcp.stape.io/mcp',
  ga4: 'https://mcp-google-analytics.stape.io/mcp',
};

const URL_VARIABLES: Record<StapeServer, string> = { gtm: 'STAPE_GTM_URL', ga4: 'STAPE_GA4_URL' };

export function stapeServerUrl(server: StapeServer): URL {
  const url = new URL(process.env[URL_VARIABLES[server]] || DEFAULT_URLS[server]);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${URL_VARIABLES[server]} debe ser una dirección https sin credenciales.`);
  }
  return url;
}
