/**
 * Filtro de las navegaciones del navegador que maneja el agente (ver
 * `lib/ssrf-guard.ts` para qué se bloquea y por qué).
 *
 * El filtro no puede vivir en `context.route`: Playwright no intercepta los
 * saltos de una redirección. Por eso cada contexto sale por un proxy HTTP local
 * que revisa el destino de cada conexión. `gotoPublicUrl` agrega la revisión del
 * protocolo (`file://`, `data:`… no pasan por ningún proxy) y un error claro.
 */
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type AddressInfo, type LookupFunction } from 'node:net';
import { pipeline, type Duplex } from 'node:stream';
import type { Browser, BrowserContext, BrowserContextOptions, Page, Request } from 'playwright';
import { assertPublicHttpUrl, resolvePublicAddresses } from '../lib/ssrf-guard.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { watchResponsiveness } from './responsiveness.js';

const log = childLogger('browser.navigation-guard');

/** Cabeceras que son de un solo tramo: no se reenvían a través del proxy. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Resuelve y valida el destino; el `lookup` devuelto fija la conexión a esas IPs. */
async function publicTarget(url: URL): Promise<{ host: string; port: number; lookup: LookupFunction }> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = await resolvePublicAddresses(host);
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
  return { host, port: Number(url.port || 80), lookup };
}

/** Solo el host: la ruta y la query pueden traer datos del sitio del cliente. */
function logBlocked(host: string, error: unknown): void {
  log.warn({ event: 'navigation.blocked', host, err: error }, 'el navegador intentó salir a un destino no permitido');
}

/** HTTPS y WebSockets: túnel `CONNECT`, sin tocar el TLS. */
function handleConnect(request: IncomingMessage, client: Duplex, head: Buffer): void {
  client.on('error', () => client.destroy());
  void (async () => {
    const url = new URL(`http://${request.url}`);
    let target;
    try {
      target = await publicTarget(url);
    } catch (error) {
      logBlocked(url.hostname, error);
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream = connect(target);
    upstream.once('error', () => client.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      pipeline(client, upstream, () => {});
      pipeline(upstream, client, () => {});
    });
    client.once('close', () => upstream.destroy());
  })().catch(() => client.destroy());
}

/** HTTP plano: el navegador manda la URL absoluta y se reenvía. */
function handleRequest(request: IncomingMessage, response: ServerResponse): void {
  void (async () => {
    const url = new URL(request.url ?? '');
    if (url.protocol !== 'http:') throw new Error('protocolo no soportado por el proxy');
    let target;
    try {
      target = await publicTarget(url);
    } catch (error) {
      logBlocked(url.hostname, error);
      response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Destino no permitido.');
      return;
    }
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !HOP_BY_HOP.has(name)));
    const upstream = httpRequest({
      ...target,
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers,
      agent: false,
    });
    upstream.on('response', (incoming) => {
      const raw: string[] = [];
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        if (!HOP_BY_HOP.has(incoming.rawHeaders[i].toLowerCase())) {
          raw.push(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
        }
      }
      // La página puede cerrar la conexión antes de que llegue la respuesta del sitio.
      if (response.destroyed) return void incoming.destroy();
      response.writeHead(incoming.statusCode ?? 502, raw);
      pipeline(incoming, response, () => {});
    });
    // Se corta la conexión en vez de responder 502: así `page.goto` sigue
    // fallando cuando el sitio no responde, igual que sin proxy.
    upstream.on('error', () => response.destroy());
    pipeline(request, upstream, () => {});
  })().catch(() => response.destroy());
}

let proxyUrl: Promise<string> | null = null;

/** Un solo proxy por proceso, solo en loopback; `unref` para no retener el proceso. */
function getEgressProxyUrl(): Promise<string> {
  proxyUrl ??= new Promise<string>((resolve, reject) => {
    const server = createServer(handleRequest);
    server.on('connect', handleConnect);
    server.once('error', (error) => {
      proxyUrl = null;
      reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
  return proxyUrl;
}

/**
 * Único modo de crear un contexto para las herramientas `browser_*`.
 * `<-loopback>` quita la excepción de Chromium que manda `localhost`, `127.*` y
 * `169.254.*` directo, sin proxy.
 */
export async function newGuardedContext(
  browser: Browser,
  options: BrowserContextOptions = {}
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...options,
    proxy: { server: await getEgressProxyUrl(), bypass: '<-loopback>' },
    // Un service worker podría reenviar pedidos por fuera de la guarda de tráfico.
    serviceWorkers: 'block',
  });
  context.on('page', (page) => void watchResponsiveness(page));
  return context;
}

/**
 * Si el pedido cambia la página: la de `page` o, sin ella, la de cualquier ventana. El de una ventana que se
 * está abriendo llega antes que su página, y pedirle el marco lanza un error que terminaría el servidor.
 */
export function isPageNavigation(request: Request, page?: Page): boolean {
  if (!request.isNavigationRequest()) return false;
  let frame;
  try {
    frame = request.frame();
  } catch {
    return !page;
  }
  return page ? frame === page.mainFrame() : frame.parentFrame() === null;
}

/** Único modo de llamar a `page.goto` con una URL que decide el modelo. */
export async function gotoPublicUrl(page: Page, url: string): Promise<void> {
  await assertPublicHttpUrl(url);

  const redirects: string[] = [];
  const onRequest = (request: Request) => {
    if (request.redirectedFrom?.() && isPageNavigation(request, page)) redirects.push(request.url());
  };
  page.on('request', onRequest);
  try {
    // La misma lectura que comprueba `mcp/sites.ts`.
    await page.goto(new URL(url).href);
  } catch (error) {
    // Redirección a `file://` y similares: la corta el propio Chromium.
    if (error instanceof Error && error.message.includes('ERR_UNSAFE_REDIRECT')) {
      throw new AppError(
        'VALIDATION_ERROR',
        `"${url}" redirige a un protocolo no permitido: solo se admite http/https.`
      );
    }
    throw error;
  } finally {
    page.off?.('request', onRequest);
    // El proxy ya cortó el salto prohibido; esto solo cambia un resultado
    // confuso (página 403 o `net::ERR_TUNNEL_CONNECTION_FAILED`, que se leería
    // como un bloqueo anti-bots) por el motivo real.
    for (const redirect of redirects) await assertPublicHttpUrl(redirect);
  }
}
