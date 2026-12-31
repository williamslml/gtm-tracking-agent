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

const clickedOn = (banner: string) => clickedIn(`<div class="cookie-consent">Usamos cookies ${banner}</div>`);
const clickedIn = async (body: string) => {
  const browser = await shared.launcher();
  const page = await (await browser.newContext()).newPage();
  await page.setContent(`${body}
    <script>window.clicked = []; document.addEventListener('click', (e) => { e.preventDefault(); window.clicked.push(e.target.id) })</script>`);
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
  ['un enlace a otra ruta de la misma página', '<a id="x" href="#/suscripcion">Aceptar</a>'],
  ['un botón dentro de un enlace', '<a href="/otra"><button id="x">Aceptar</button></a>'],
])('no marca %s', async (_name, banner) => {
  expect(await clickedOn(banner)).toEqual([]);
});

it.each([
  ['Aceptar y pagar'],
  ['Aceptar pedido'],
  ['Accept and subscribe'],
  ['Accept offer'],
  ['Aceptar y enviar'],
  ['Aceptar" aria-label="Aceptar y eliminar mi cuenta'],
])('no pulsa «%s», aunque la ventana nombre las cookies', async (text) => {
  const [name, aria] = text.split('" aria-label="');
  const button = `<button type="button" id="x" aria-label="${aria ?? name}">${name}</button>`;
  expect(await clickedIn(`<div role="dialog">Confirma. Ver política de cookies ${button}</div>`)).toEqual([]);
});

it.each([
  ['<html class="js cookies"><body>', '</body></html>'],
  ['<div class="cookies-enabled">', '<footer>Política de cookies</footer></div>'],
])('no toma por aviso a toda la página: %s', async (open, close) => {
  const banner = '<div id="cookie-banner">Usamos cookies <button id="aviso">Aceptar</button></div>';
  const page = `${open}<button id="otro">Aceptar</button><p>Cookies</p>`;
  expect(await clickedIn(`${page}${close}`)).toEqual([]);
  expect(await clickedIn(`${page}${banner}${close}`)).toEqual(['aviso']);
});

it.each([
  ['«Aceptar y continuar»', '<button id="x">Aceptar y continuar</button>'],
  ['un botón suelto', '<button id="x">Aceptar</button>'],
  ['un botón de tipo button en un formulario', '<form><button type="button" id="x">Aceptar</button></form>'],
  ['un enlace con #', '<a id="x" href="#">Aceptar</a>'],
  ['un enlace con #!', '<a id="x" href="#!">Aceptar</a>'],
  ['un enlace que solo corre código', '<a id="x" href="javascript:void(0)">Aceptar</a>'],
  ['un enlace sin dirección', '<a id="x" role="button">Aceptar todo</a>'],
  ['«I accept»', '<button id="x">I accept</button>'],
  ['«Sí, acepto»', '<button id="x">Sí, acepto</button>'],
  ['«Consentir», de Google', '<button id="x">Consentir</button>'],
  ['un aviso conocido aunque envíe un formulario', '<form><button id="onetrust-accept-btn-handler">OK</button></form>'],
])('sigue respondiendo con %s', async (_name, banner) => {
  expect(await clickedOn(banner)).toHaveLength(1);
});

it('responde un aviso fijo que tiene su propio pie', async () => {
  const banner = `<div class="cookie-bar" style="position: fixed; bottom: 0">Usamos cookies <footer><button id="x">Aceptar</button></footer></div>`;
  expect(await clickedIn(banner)).toEqual(['x']);
});

it.each([
  ['accept', 'Accept All'],
  ['reject', 'Deny'],
] as const)('responde un aviso dentro de un componente web, como el de Usercentrics: %s', async (choice, text) => {
  const browser = await shared.launcher();
  const page = await (await browser.newContext()).newPage();
  await page.setContent(`<main>Hola</main><div id="usercentrics-root"></div><script>
    const root = document.getElementById('usercentrics-root').attachShadow({ mode: 'open' });
    root.innerHTML = '<div role="dialog">We use cookies <button>Deny</button><button>Accept All</button></div>';
    root.addEventListener('click', (event) => (window.clicked = event.target.textContent));</script>`);
  expect(await answerConsent(page, choice)).toBe(true);
  expect(await page.evaluate('window.clicked')).toBe(text);
  await browser.close();
});

it('al mirar la página, la respuesta al aviso no escribe en el sitio', async () => {
  requests = [];
  await observePage(`http://public.test:${site.port}/`, [], { launchBrowser: shared.launcher, consent: 'accept' });
  expect(requests).toContain('GET /');
  expect(requests).not.toContain('POST /api/consentimiento');
});
