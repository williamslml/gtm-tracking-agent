/**
 * Caminos que no pasan por la intercepción normal: redirecciones, iframes de otro sitio, ventanas nuevas y workers
 * compartidos. Las plataformas de esta prueba no están en la lista HSTS del navegador, así que sin la guarda sus
 * envíos sí llegan al servidor local: el control lo comprueba.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'otro-sitio.test', 'analytics.tiktok.com']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { installLiveTrafficGuard } from '../src/browser/live-traffic-guard.js';
import { gotoPublicUrl, newGuardedContext } from '../src/browser/navigation-guard.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let platform: LocalServer;
let site: LocalServer;
let received: string[] = [];

const send = (from: string) => `new Image().src = '/salto?${from}';`;
const PAGES: Record<string, () => string> = {
  '/imagen': () => `<script>${send('imagen')}</script>`,
  '/fetch': () => `<script>fetch('/salto?fetch', { method: 'POST', mode: 'no-cors' }).catch(() => {})</script>`,
  '/dos-saltos': () => `<script>new Image().src = '/antes?dos'</script>`,
  '/iframe': () => `<iframe src="/imagen"></iframe>`,
  '/iframe-ajeno': () => `<iframe src="http://otro-sitio.test:${site.port}/imagen"></iframe>`,
  '/iframe-que-redirige': () => `<iframe src="/salto?iframe"></iframe>`,
  '/ventana': () => `<button onclick="window.open('/imagen')">Abrir</button>`,
  '/ventana-que-redirige': () => `<button onclick="window.open('/salto?ventana')">Abrir</button>`,
  '/worker': () =>
    `<script>new Worker(URL.createObjectURL(new Blob(["fetch('http://public.test:${site.port}/salto?worker', { mode: 'no-cors' }).catch(() => {})"])))</script>`,
  '/compartido': () =>
    `<script>try { new SharedWorker('/compartido.js') } catch { document.title = 'sin worker' }</script>`,
  '/libreria': () => `<script src="/libreria.js"></script>`,
};

beforeAll(async () => {
  platform = await localServer((request, response) => {
    received.push(request.url!);
    response
      .writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' })
      .end("document.title = 'cargada'");
  });
  const target = `http://analytics.tiktok.com:${platform.port}`;
  site = await localServer((request, response) => {
    const [path, query] = request.url!.split('?');
    const redirect = (location: string) => response.writeHead(302, { location }).end();
    if (path === '/salto') return void redirect(`${target}/api/v2/pixel?${query}`);
    if (path === '/antes') return void redirect(`/salto?${query}`);
    if (path === '/libreria.js') return void redirect(`${target}/i18n/pixel/events.js`);
    if (path === '/compartido.js')
      return void response
        .writeHead(200, { 'content-type': 'application/javascript' })
        .end(`fetch('${target}/api/v2/pixel?compartido', { method: 'POST', mode: 'no-cors' }).catch(() => {})`);
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGES[path!]?.() ?? '');
  });
});
beforeEach(() => {
  received = [];
});
afterAll(async () => {
  await shared.close();
  site.close();
  platform.close();
});

/** Abre la página y espera a que lo que intente enviar haya salido o se haya cortado. */
async function visit(path: string, isGuarded: boolean): Promise<{ title: string; blocked: number }> {
  const context = await newGuardedContext(await shared.launcher());
  try {
    const log = isGuarded ? await installLiveTrafficGuard(context, []) : null;
    const page = await context.newPage();
    await gotoPublicUrl(page, `http://public.test:${site.port}${path}`);
    if (path.startsWith('/ventana')) await page.click('button');
    const isDone = () => received.length > 0 || (log?.blockedPlatformHits.length ?? 0) > 0;
    for (let round = 0; round < 40 && !isDone(); round += 1) await page.waitForTimeout(100);
    await page.waitForTimeout(300);
    return { title: await page.title(), blocked: log?.blockedPlatformHits.length ?? 0 };
  } finally {
    await context.close();
  }
}

it.each([
  '/imagen',
  '/dos-saltos',
  '/iframe',
  '/iframe-ajeno',
  '/iframe-que-redirige',
  '/ventana',
  '/ventana-que-redirige',
  '/worker',
])('un envío por redirección no llega a la plataforma: %s', async (path) => {
  await visit(path, false);
  expect(received.length, 'control: sin la guarda sí llega').toBeGreaterThan(0);
  received = [];
  const { blocked } = await visit(path, true);
  expect(received).toEqual([]);
  expect(blocked).toBeGreaterThan(0);
});

it('tampoco el de un POST del sitio que redirige', async () => {
  await visit('/fetch', false);
  expect(received).toEqual(['/api/v2/pixel?fetch']);
  received = [];
  await visit('/fetch', true);
  expect(received).toEqual([]);
});

it('un worker compartido no envía por fuera de la guarda', async () => {
  await visit('/compartido', false);
  expect(received).toEqual(['/api/v2/pixel?compartido']);
  received = [];
  expect((await visit('/compartido', true)).title).toBe('sin worker');
  expect(received).toEqual([]);
});

it('la librería de una plataforma carga aunque llegue por una redirección', async () => {
  expect((await visit('/libreria', true)).title).toBe('cargada');
  expect(received).toEqual(['/i18n/pixel/events.js']);
});
