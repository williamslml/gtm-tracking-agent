/** Al recorrer una ruta no se pulsa lo que compra, envía, borra o cierra la sesión, aunque lleve la marca de un menú. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { createExplorer } from '../src/browser/route-explorer.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
const requests: string[] = [];

/** Cada botón actúa con un GET, que la guarda no detiene. */
const button = (attributes: string, text: string) =>
  `<button type="button" ${attributes} onclick="fetch('/hizo?${encodeURIComponent(text)}')">${text}</button>`;
const ACTS: Array<[string, string]> = [
  ['aria-controls="panel"', 'Agregar al carrito'],
  ['aria-expanded="false"', 'Comprar ahora'],
  ['aria-haspopup="dialog"', 'Eliminar cuenta'],
  ['aria-haspopup="menu"', 'Cerrar sesión'],
  ['role="tab"', 'Log out'],
  ['data-toggle="collapse"', 'Enviar'],
  ['aria-expanded="false"', 'Place order'],
  ['aria-expanded="false" aria-label="Delete item"', '×'],
];
const SHOWS: Array<[string, string]> = [
  ['aria-expanded="false"', '¿Cómo comprar?'],
  ['aria-expanded="false"', 'Envíos y devoluciones'],
  ['aria-haspopup="menu"', 'Comprar por categoría'],
  ['role="tab"', 'Comprar'],
  ['aria-expanded="false"', 'Payments'],
];
const LINK_MENU = `<a href="javascript:void(0)" aria-expanded="false" onclick="document.getElementById('sub').hidden = false">Servicios</a><div id="sub" hidden><a href="/hogar">Hogar</a></div>`;
/** Un correo escrito para que no lo lea un robot. */
const EMAIL = 'Hola, ana&#x200B;@ejemplo.com';

beforeAll(async () => {
  site = await localServer((request, response) => {
    requests.push(`${request.method} ${decodeURIComponent(request.url!)}`);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      `${LINK_MENU}<div id="panel">Panel</div><button type="button">${EMAIL}</button>${[...ACTS, ...SHOWS].map(([attributes, text]) => button(attributes, text)).join('')}
        <script>addEventListener('pagehide', () => fetch('/al-cerrar', { method: 'POST', keepalive: true, body: 'x' }))</script>`
    );
  });
});
afterAll(async () => {
  await shared.close();
  site.close();
});

it('abre los menús, no pulsa lo que actúa y no deja salir lo pendiente al cerrar', async () => {
  const browser = await shared.launcher();
  const explorer = await createExplorer(browser, 'desktop', 'accept');
  const visit = await explorer.visit(`http://public.test:${site.port}/`, () => true);
  // Lo que se envía al cerrar la página tarda un momento en llegar.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await explorer.close();
  await browser.close();
  if ('skipped' in visit) throw new Error(visit.skipped);
  expect(requests.filter((line) => line.startsWith('GET /hizo')).sort()).toEqual(
    SHOWS.map(([, text]) => `GET /hizo?${text}`).sort()
  );
  expect(visit.notPressed.map((item) => item.label)).toEqual(
    expect.arrayContaining(ACTS.map(([, text]) => (text === '×' ? 'Delete item' : text)))
  );
  expect(visit.links.map((link) => new URL(link).pathname)).toContain('/hogar');
  expect(visit.elements).toContainEqual(expect.objectContaining({ label: 'Hogar', revealedBy: 'Servicios' }));
  expect(requests).not.toContain('POST /al-cerrar');
  expect(visit.elements.map((element) => element.label)).toContain('Hola, [correo]');
});
