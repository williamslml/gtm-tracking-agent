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
  ['aria-expanded="false"', 'Añadir a la cesta'],
  ['aria-haspopup="true"', 'Agregar a la bolsa'],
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
/** Menús que tardan en recorrerse y que, al abrirse, intentan escribir. */
const MANY_MENUS =
  `<button aria-expanded="false" onclick="fetch('/abrio'); fetch('/escribe', { method: 'POST' })">Menú</button>`.repeat(
    12
  );
/** Una página que arma su contenido con pedidos POST, como las que usan GraphQL. */
const LOADS_BY_POST = `<main id="lista"></main><script>
  let count = 0;
  const next = () => fetch('/graphql', { method: 'POST', body: '{"pagina":' + count + '}' }).then(() => {
    lista.insertAdjacentHTML('beforeend', '<button type="button">Producto ' + 'abc'[count] + '</button>');
    if (++count < 3) next();
  });
  next();
</script>`;
/** Un correo escrito para que no lo lea un robot. */
const EMAIL = 'Hola, ana&#x200B;@ejemplo.com';

beforeAll(async () => {
  site = await localServer((request, response) => {
    requests.push(`${request.method} ${decodeURIComponent(request.url!)}`);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (request.url === '/rota')
      return void response.end("<script>document.querySelectorAll = () => { throw new Error('roto') }</script>");
    if (request.url === '/muchos-menus') return void response.end(MANY_MENUS);
    if (request.url === '/carga-por-post') return void response.end(LOADS_BY_POST);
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

it('abrir menús en un contexto no frena lo que otro pide para cargar', async () => {
  const browser = await shared.launcher();
  const [pressing, loading] = await Promise.all([
    createExplorer(browser, 'mobile', 'accept'),
    createExplorer(browser, 'desktop', 'accept'),
  ]);
  const url = (path: string) => `http://public.test:${site.port}${path}`;
  const menus = pressing.visit(url('/muchos-menus'), () => true);
  await vi.waitFor(() => expect(requests).toContain('GET /abrio'), { timeout: 60_000, interval: 50 });
  const visit = await loading.visit(url('/carga-por-post'), () => true);
  await menus;
  await Promise.all([pressing.close(), loading.close()]);
  await browser.close();
  if ('skipped' in visit) throw new Error(visit.skipped);
  expect(visit.endpoints).toEqual([expect.objectContaining({ path: '/graphql', status: 200, count: 3 })]);
  expect(visit.elements.map((element) => element.label)).toEqual(['Producto a', 'Producto b', 'Producto c']);
  expect(requests).not.toContain('POST /escribe');
});

it('una página que no se deja leer queda omitida y no detiene el recorrido', async () => {
  const explorer = await createExplorer(await shared.launcher(), 'desktop', 'accept');
  expect(await explorer.visit(`http://public.test:${site.port}/rota`, () => true)).toEqual({
    skipped: 'no se pudo leer la página',
  });
  await explorer.close();
});
