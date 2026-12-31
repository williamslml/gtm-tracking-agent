/**
 * Una página que envía por todos los mecanismos que usan los tags, y un servidor local que hace de plataforma y
 * de sitio y anota lo que le llega. Quien lo usa simula `ssrf-guard` con `isLocalTrafficHost`.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from 'vitest';
import { closeAllQaSessions } from '../../src/browser/runner.js';
import { closeQaSession, pendingBrowsers, type BrowserLauncher } from '../../src/browser/sessions.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './browser.js';
import { PLATFORMS } from './traffic-hosts.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

export const shared = sharedBrowser();
let site: LocalServer;
let platform: LocalServer;
export let baseUrl: string;
export let received: string[] = [];
export let siteWrites: string[] = [];
/** Hosts a los que la página intentó enviar y la guarda cortó. */
let blockedHosts = new Set<string>();

export const launcher: BrowserLauncher = async () => {
  const browser = await shared.launcher();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    context.on('requestfailed', (request) => {
      const { hostname } = new URL(request.url());
      if (hostname !== 'public.test' && request.failure()?.errorText.includes('BLOCKED_BY_CLIENT'))
        blockedHosts.add(hostname);
    });
    return context;
  };
  return browser;
};

function pageHtml(port: number): string {
  const url = (host: string, path: string) => `http://${host}:${port}${path}`;
  return `<!doctype html><html><body>
    <button id="cta">Quiero una demo</button>
    <button id="ir">Salir del sitio</button>
    <iframe name="oculto" hidden></iframe>
    <iframe hidden src="${url('1234567.fls.doubleclick.net', '/activityi;src=1234567;type=a;cat=b;ord=1')}"></iframe>
    <form id="meta" method="post" target="oculto" action="${url('www.facebook.com', '/tr/')}"><input name="ev" value="PageView"></form>
    <form id="google" method="post" target="oculto-dos" action="${url('www.google.com', '/ccm/collect')}"><input name="ev" value="PageView"></form>
    <iframe name="oculto-dos" hidden></iframe>
    <iframe hidden src="${url('ad.doubleclick.net', '/activityi;src=7654321;type=a;cat=b;ord=1')}"></iframe>
    <script async src="http://www.googletagmanager.com:${port}/gtm.js?id=GTM-PRUEBA1"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001&en=page_view')}', '');
      navigator.sendBeacon('${url('www.google.com', '/pagead/form-data?ev=beacon')}', '');
      new Image().src = '${url('px.ads.linkedin.com', '/collect?pid=12345')}';
      new Image().src = '${url('bat.bing.com', '/action/0?ti=1234567&evt=pageLoad')}';
      fetch('${url('analytics.tiktok.com', '/api/v2/pixel')}', { method: 'POST', body: '{}', mode: 'no-cors', keepalive: true }).catch(() => {});
      for (const src of ['${url('googleads.g.doubleclick.net', '/pagead/viewthroughconversion/123456789/?random=1&fmt=4')}', '${url('analytics.twitter.com', '/i/adsct?type=javascript&txn_id=abcde')}']) {
        const script = document.createElement('script');
        script.src = src;
        document.head.append(script);
      }
      // El worker tarda en arrancar: avisa cuando ya intentó su envío, para que una prueba pueda esperarlo.
      new Worker(URL.createObjectURL(new Blob(["fetch('${url('www.clarity.ms', '/collect')}', { method: 'POST', body: 'x', mode: 'no-cors' }).catch(() => {}).then(() => postMessage('listo'))"]))).onmessage = () => {
        document.body.insertAdjacentHTML('beforeend', '<button id="worker-listo">Listo</button>');
      };
      document.getElementById('meta').submit();
      document.getElementById('google').submit();
      fetch('/api/al-cargar', { method: 'POST', body: '{}' }).catch(() => {});
      document.getElementById('cta').addEventListener('click', () => {
        window.dataLayer.push({ event: 'clic_cta' });
        navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001')}', 'en=clic_cta');
      });
      document.getElementById('ir').addEventListener('click', () => {
        window.dataLayer.push({ event: 'salida' });
        navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001')}', 'en=salida');
        location.href = '/gracias';
      });
    </script></body></html>`;
}

beforeAll(async () => {
  platform = await localServer((request, response) => {
    if (request.url?.startsWith('/gtm.js')) {
      response.writeHead(200, { 'content-type': 'application/javascript' });
      response.end("window.google_tag_manager = { 'GTM-PRUEBA1': {} };");
      return;
    }
    received.push(`${request.method} ${request.headers.host}${request.url}`);
    response.writeHead(204).end();
  });
  site = await localServer((request, response) => {
    if (request.method !== 'GET') {
      siteWrites.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    if (request.url === '/sdk/tracking-sdk.min.js') {
      // Una versión publicada anterior: ocupa el lugar del SDK y no conoce los pasos.
      response
        .writeHead(200, { 'content-type': 'application/javascript' })
        .end(
          'window.__trackingSdkDispatcher = true; window.__trackingSdkEngine = true; window.tracker = { registerEvent: function () {} };'
        );
      return;
    }
    if (request.url === '/sdk-viejo') {
      response
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<script src="/sdk/tracking-sdk.min.js"></script><a href="#">Ir</a>');
      return;
    }
    if (request.url === '/multipagina' || request.url === '/csp') {
      const csp = request.url === '/csp' ? { 'content-security-policy': "default-src 'self'; script-src 'self'" } : {};
      response
        .writeHead(200, { 'content-type': 'text/html', ...csp })
        .end(
          '<a href="/gracias">Ir</a><form action="/gracias"><button>Enviar</button></form><input><select><option>A</option><option value="b">Plan B</option></select>'
        );
      return;
    }
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(request.url === '/gracias' ? '<p>Gracias</p>' : pageHtml(platform.port));
  });
  baseUrl = `http://public.test:${site.port}/`;
});

beforeEach(() => {
  received = [];
  siteWrites = [];
  blockedHosts = new Set();
  vi.stubEnv('QA_NAV_DELAY_MS', '300');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '300');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});

afterAll(async () => {
  await shared.close();
  site.close();
  platform.close();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 1_000));
export const click = [{ type: 'click' as const, selector: '#cta' }];
export const environment = { authorizationCode: 'auth-prueba', environmentId: '1' };

/**
 * Cada camino cierra el navegador que abrió. Se mira antes de `closeAllQaSessions`, que cerraría también las fugas.
 * Los resultados con sesión se cierran primero: esa sí queda abierta a propósito.
 */
export async function expectBrowsersClosed(...results: Array<{ sessionId?: string }>): Promise<void> {
  for (const { sessionId } of results) if (sessionId) await closeQaSession(sessionId);
  expect(shared.openLaunches()).toBe(0);
  expect(pendingBrowsers.size).toBe(0);
}

export async function expectNothingSent(): Promise<void> {
  await expect.poll(() => [...blockedHosts].sort(), { timeout: 10_000 }).toEqual([...PLATFORMS].sort());
  // También al cerrar la página, cuando salen los envíos con keepalive.
  await closeAllQaSessions();
  await settle();
  expect(received).toEqual([]);
}
