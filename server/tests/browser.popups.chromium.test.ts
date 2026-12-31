/** Una acción que abre otra ventana, como un enlace de WhatsApp, no interrumpe la prueba ni el servidor. Con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'www.googletagmanager.com']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { createExplorer } from '../src/browser/route-explorer.js';
import { closeAllQaSessions, runQaSuite } from '../src/browser/runner.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
let baseUrl: string;
let requests: string[] = [];
/** Lo que Node haría terminar el proceso. */
const rejections: unknown[] = [];
const onRejection = (reason: unknown) => rejections.push(reason);

const ACTIONS: Record<string, string> = {
  '/enlace': '<a id="abrir" href="/otra" target="_blank" onclick="dataLayer.push({event:\'abrio\'})">WhatsApp</a>',
  '/redirige':
    '<a id="abrir" href="/salto" target="_blank" onclick="dataLayer.push({event:\'abrio\'})">Con redirección</a>',
  '/formulario':
    '<form action="/enviar" method="post" target="_blank" onsubmit="dataLayer.push({event:\'abrio\'})"><button id="abrir">Enviar</button></form>',
  '/menu': '<button aria-expanded="false" onclick="window.open(\'/otra\')">Menú</button>',
};

beforeAll(async () => {
  site = await localServer((request, response) => {
    const path = request.url!.split('?')[0]!;
    if (path === '/gtm.js') return void response.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    requests.push(`${request.method} ${path}`);
    if (path === '/salto') return void response.writeHead(302, { location: '/otra' }).end();
    const gtm = `<script src="http://www.googletagmanager.com:${site.port}/gtm.js?id=GTM-PRUEBA1"></script>`;
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(`<script>window.dataLayer = []</script>${gtm}${ACTIONS[path] ?? 'ok'}`);
  });
  baseUrl = `http://public.test:${site.port}`;
  process.on('unhandledRejection', onRejection);
});
beforeEach(() => {
  requests = [];
  rejections.length = 0;
});
afterAll(async () => {
  process.off('unhandledRejection', onRejection);
  await closeAllQaSessions();
  await shared.close();
  site.close();
});

it.each([
  ['un enlace', '/enlace', 'GET /otra', false],
  ['un enlace que redirige', '/redirige', 'GET /otra', false],
  ['un formulario', '/formulario', 'POST /enviar', true],
])('%s que abre otra ventana', async (_name, path, opened, sentToSite) => {
  const [result] = await runQaSuite(
    {
      baseUrl: baseUrl + path,
      authorizationCode: 'a',
      environmentId: '1',
      items: [
        {
          itemId: 'a',
          expectedEvent: 'abrio',
          interactions: [
            { type: 'click', selector: '#abrir' },
            { type: 'wait', ms: 500 },
          ],
        },
      ],
    },
    shared.launcher
  );
  expect(result!.error).toBeUndefined();
  expect(result).toMatchObject({ passed: true, sentToSite });
  await expect.poll(() => requests).toContain(opened);
  expect(rejections).toEqual([]);
});

it('al recorrer una ruta, la ventana que abre un menú no llega al sitio', async () => {
  const browser = await shared.launcher();
  const explorer = await createExplorer(browser, 'desktop', 'accept');
  const visit = await explorer.visit(`${baseUrl}/menu`, () => true);
  await explorer.close();
  await browser.close();
  expect(visit).toMatchObject({ endPath: '/menu' });
  expect(requests).not.toContain('GET /otra');
  expect(rejections).toEqual([]);
});
