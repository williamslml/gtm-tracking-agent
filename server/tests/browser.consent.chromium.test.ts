/** Responder el aviso de cookies no envía formularios, no sigue enlaces y no escribe en el sitio. Con navegador real. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { observePage } from '../src/browser/page-observer.js';
import { answerConsent } from '../src/browser/page-conditions.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
let requests: string[] = [];
beforeAll(async () => {
  site = await localServer((request, response) => {
    requests.push(`${request.method} ${request.url!.split('?')[0]}`);
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<div id="cookie-banner">Usamos cookies <button onclick="fetch('/api/consentimiento', { method: 'POST' }); this.parentNode.remove()">Aceptar</button></div>`
      );
  });
});
afterAll(async () => {
  await shared.close();
  site.close();
});

const clickedOn = async (banner: string) => {
  const browser = await shared.launcher();
  const page = await (await browser.newContext()).newPage();
  await page.setContent(`<script>window.clicked = []</script><div class="cookie-consent">Usamos cookies ${banner}</div>
    <script>document.addEventListener('click', (e) => { e.preventDefault(); window.clicked.push(e.target.id) })</script>`);
  await answerConsent(page, 'accept');
  const clicked = await page.evaluate('window.clicked');
  await browser.close();
  return clicked;
};

it.each([
  ['un botón sin tipo dentro de un formulario', '<form><button id="x">Aceptar</button></form>'],
  ['un input submit dentro de un formulario', '<form><input type="submit" id="x" value="Aceptar"></form>'],
  [
    'un botón que envía un formulario de fuera',
    '<button id="x" type="submit" form="f">Aceptar</button></div><form id="f"></form><div>',
  ],
  ['un enlace a otra página', '<a id="x" href="/aceptar-y-suscribirme">Aceptar</a>'],
  ['un botón dentro de un enlace', '<a href="/otra"><button id="x">Aceptar</button></a>'],
])('no marca %s', async (_name, banner) => {
  expect(await clickedOn(banner)).toEqual([]);
});

it.each([
  ['un botón suelto', '<button id="x">Aceptar</button>'],
  ['un botón de tipo button en un formulario', '<form><button type="button" id="x">Aceptar</button></form>'],
  ['un enlace con #', '<a id="x" href="#">Aceptar</a>'],
  ['un aviso conocido aunque envíe un formulario', '<form><button id="onetrust-accept-btn-handler">OK</button></form>'],
])('sigue respondiendo con %s', async (_name, banner) => {
  expect(await clickedOn(banner)).toHaveLength(1);
});

it('al mirar la página, la respuesta al aviso no escribe en el sitio', async () => {
  requests = [];
  await observePage(`http://public.test:${site.port}/`, [], { launchBrowser: shared.launcher, consent: 'accept' });
  expect(requests).toContain('GET /');
  expect(requests).not.toContain('POST /api/consentimiento');
});
