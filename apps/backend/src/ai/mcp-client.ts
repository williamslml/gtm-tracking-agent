/**
 * Cliente MCP (experimental_createMCPClient del Vercel AI SDK) que
 * conecta el modelo de IA elegido por el usuario con el servidor MCP
 * de herramientas de GTM (../mcp/server.ts), vía stdio — mismo patrón
 * que `TagManager.Accounts...` no aplica acá, esto es transporte MCP,
 * no la API de GTM en sí.
 */
import { experimental_createMCPClient as createMCPClient } from '@ai-sdk/mcp';
import { Experimental_StdioMCPTransport as StdioMCPTransport, type StdioConfig } from '@ai-sdk/mcp/mcp-stdio';

/**
 * En desarrollo corre el servidor vía `tsx` directo sobre el `.ts` (no hay
 * paso de build); en producción usa el `dist/` ya compilado por
 * `npm run build` — mismo criterio que los scripts `dev`/`start` de
 * `package.json` (ver DEVELOPMENT.md).
 *
 * Bug real encontrado y confirmado (2026-09-15, investigando por qué el chat
 * pedía credenciales OAuth en vivo): a diferencia de los
 * scripts `dev`/`dev:mcp`/`start`/`start:mcp` de `package.json`, que SIEMPRE
 * cargan `--env-file=.env` explícito, este comando spawneaba `tsx`/`node`
 * sin ese flag y sin pasar `env` al StdioConfig. `StdioMCPTransport` arma el
 * entorno del proceso hijo con `getEnvironment()`
 * (node_modules/@ai-sdk/mcp/src/tool/mcp-stdio/get-environment.ts), que por
 * diseño NUNCA hereda el `process.env` completo del padre — solo una lista
 * chica de variables "seguras" (PATH, APPDATA, TEMP, etc. en Windows). El
 * resultado: el proceso hijo donde corren TODAS las tools `gtm_*` arrancaba
 * sin `GOOGLE_SERVICE_ACCOUNT_JSON` (ni ninguna otra variable de `.env`) sin
 * importar que el proceso principal (Fastify) sí la tuviera bien cargada —
 * de ahí el error real "GOOGLE_SERVICE_ACCOUNT_JSON no está configurada" que
 * el modelo veía y, sin instrucción de cómo manejarlo, terminaba
 * improvisando (pidiendo credenciales OAuth al usuario).
 *
 * Arreglo, en los dos modos: lista permitida explícita (`MCP_ENV_ALLOWLIST`)
 * más `--env-file-if-exists=.env`, que no falla cuando no hay `.env` (app de
 * escritorio) y nunca pisa lo ya heredado. Toda variable nueva que lea el
 * proceso hijo tiene que agregarse a la lista.
 */
export const MCP_ENV_ALLOWLIST = [
  'APP_BASE_URL',
  'APP_NAME',
  'APP_PUBLIC_URL',
  'BETTER_AUTH_SECRET',
  'CREDENTIALS_ENCRYPTION_KEY',
  'DATABASE_URL',
  'GOOGLE_GA4_SERVICE_ACCOUNT_JSON',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID',
  'GOOGLE_ORG_ADMIN_OAUTH_CLIENT_SECRET',
  'GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON',
  'GOOGLE_SERVICE_ACCOUNT_JSON',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'LOG_LEVEL',
  'NODE_ENV',
  'NODE_EXTRA_CA_CERTS',
  'NOTIFICATIONS_FROM_EMAIL',
  'NO_PROXY',
  'PLAYWRIGHT_BROWSERS_PATH',
  'PLAYWRIGHT_HEADLESS',
  'QA_JS_HOOKS',
  'QA_LINK_SECRET',
  'QA_NAV_DELAY_MS',
  'QA_NETWORK_MATCH_TIMEOUT_MS',
  'QA_TARGET_TIMEOUT_MS',
  'QA_TRACKING_GRACE_MS',
  'GTM_AGENT_DATA_DIR',
  'GTM_AGENT_DESKTOP_AUTH',
  'GTM_AGENT_GOOGLE_ANY_ACCOUNT',
  'GTM_AGENT_NODE_PATH',
  'GTM_AGENT_STAPE_CONCURRENCY',
  'RESEND_API_KEY',
  // Conexión con Stape (stape/): dirección de retorno y servidores.
  'PORT',
  'STAPE_GA4_URL',
  'STAPE_GTM_URL',
  'TRACKING_SDK_URL',
  'TRUSTED_PROXY_CIDRS',
] as const;

export function resolveServerCommand(): StdioConfig {
  const env = Object.fromEntries(
    MCP_ENV_ALLOWLIST.flatMap((key) => process.env[key] === undefined ? [] : [[key, process.env[key]!]])
  );

  if (process.env.NODE_ENV === 'production') {
    return {
      command: process.env.GTM_AGENT_NODE_PATH ?? 'node',
      args: ['--env-file-if-exists=.env', 'dist/src/mcp/server.js'],
      env,
    };
  }
  // StdioMCPTransport llama a spawn() con shell:false fijo, sin forma de
  // cambiarlo (ver node_modules/@ai-sdk/mcp/mcp-stdio/create-child-process.ts). En
  // Windows ni 'npx' (ENOENT — no es un .exe) ni 'npx.cmd' directo (EINVAL —
  // spawn() sin shell no puede ejecutar un .cmd) funcionan; la forma estable
  // de correr un .cmd sin shell:true es pasárselo a cmd.exe explícitamente.
  if (process.platform === 'win32') {
    return {
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', 'npx', 'tsx', '--env-file-if-exists=.env', 'src/mcp/server.ts'],
      env,
    };
  }
  return { command: 'npx', args: ['tsx', '--env-file-if-exists=.env', 'src/mcp/server.ts'], env };
}

export async function createGtmMcpClient() {
  const transport = new StdioMCPTransport(resolveServerCommand());
  return createMCPClient({ transport, name: 'gtm-mcp-client' });
}

// Awaited<ReturnType<...>> porque experimental_createMCPClient no exporta
// el tipo del cliente que devuelve.
type GtmMcpClient = Awaited<ReturnType<typeof createGtmMcpClient>>;

let cachedClientPromise: Promise<GtmMcpClient> | null = null;

/**
 * Singleton: el transporte stdio spawnea un proceso (src/mcp/server.ts) —
 * crear uno nuevo por cada turno de chat sería carísimo. Se reutiliza la
 * misma conexión entre requests, igual que getGtmClient()/getPublishGtmClient()
 * reutilizan su cliente autenticado.
 */
export function getSharedMcpClient(): Promise<GtmMcpClient> {
  if (!cachedClientPromise) {
    // Si el arranque del proceso MCP falla (spawn, `.env` ausente, ENOENT), NO se
    // cachea la promesa rechazada: antes quedaba pegada para siempre y todas las
    // herramientas de GTM del chat fallaban hasta reiniciar el backend (auditoría
    // 2026-09-19). Se limpia el caché para que el próximo turno reintente.
    cachedClientPromise = createGtmMcpClient().catch((error) => {
      cachedClientPromise = null;
      throw error;
    });
  }
  return cachedClientPromise;
}

/** Sólo para tests: fuerza la próxima getSharedMcpClient() a reconectar. */
export function resetSharedMcpClientForTests(): void {
  cachedClientPromise = null;
}
