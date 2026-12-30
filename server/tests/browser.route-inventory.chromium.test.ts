/** Inventario de rutas de una propiedad registrada: una tienda y un consultorio, con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'otro.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { inventoryRoutes } from '../src/browser/route-inventory.js';
import { registerProperty } from '../src/gtm/client.js';
import { setContainerRole } from '../src/gtm/container-roles.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS * 3, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>@media (max-width: 500px) { .wide { display: none } } @media (min-width: 501px) { .narrow { display: none } }</style></head><body>${body}</body></html>`;
const banner = `<div id="cookie-banner" role="dialog">Usamos cookies <button onclick="localStorage.consent=1; fetch('/api/consentimiento', {method:'POST'}); this.parentNode.remove(); ">Aceptar todo</button><button onclick="localStorage.consent=0; this.parentNode.remove(); document.body.insertAdjacentHTML('beforeend','<a href=/tienda/sin-seguimiento>Aviso</a>')">Rechazar</button></div><script>if (localStorage.consent !== undefined) document.getElementById('cookie-banner').remove()</script>`;

const SHOP: Record<string, string> = {
  '/tienda': page(`${banner}<h1>Tienda</h1><nav><a href="/tienda/producto/1?ref=x">Uno</a> <a href="/tienda/producto/2">Dos</a> <a href="/tienda/producto/3">Tres</a> <a href="/tienda/envios">Envíos</a> <a href="/otra-area">Fuera</a> <a href="https://ajeno.test/">Ajeno</a></nav>
    <button class="wide">Buscar en escritorio</button><button class="narrow" aria-expanded="false" aria-controls="menu" onclick="document.getElementById('menu').hidden=false">Menú</button><ul id="menu" hidden><li><a href="/tienda/ofertas">Ofertas</a></li></ul>
    <button aria-expanded="false" aria-controls="more" onclick="document.getElementById('more').hidden=false; fetch('/api/catalogo?q=1')">Ver más</button><div id="more" hidden><button id="inside">Comparar</button></div>
    <button aria-haspopup="dialog" onclick="fetch('/api/favoritos', {method:'POST', body: JSON.stringify({sku: 'x'})})">Favorito</button>
    <button id="wipe" onclick="fetch('/api/borrar', {method:'DELETE'})">Vaciar</button>
    <form action="/api/pagar" method="post"><input name="tarjeta"><button>Pagar</button></form>`),
  '/tienda/producto/1': page(`<h1>Zapato</h1><button>Agregar</button>`),
  '/tienda/producto/2': page(`<h1>Zapato</h1><button>Agregar</button>`),
  '/tienda/producto/3': page(`<h1>Servicio de instalación</h1><button>Cotizar</button>`),
  '/tienda/envios': page(`<h1>Envíos</h1>`),
  '/tienda/desde-el-mapa': page(`<h1>Mapa</h1>`),
  '/tienda/ofertas': page(`<h1>Ofertas</h1>`),
  '/tienda/cuenta': page(`<h1>Entrar</h1><form method="post"><input type="password" name="clave"><button>Entrar</button></form>`),
  '/tienda/sin-seguimiento': page(''),
  '/sin-seguimiento': page(''),
};
const CLINIC: Record<string, string> = {
  '/': page(`<h1>Consultorio</h1><div role="tablist"><button role="tab" aria-selected="true">Adultos</button><button role="tab" aria-selected="false" onclick="document.getElementById('kids').hidden=false">Niños</button></div><div id="kids" hidden><a href="/pediatria">Pediatría</a></div>
    <details><summary>Horarios</summary><a href="/horarios">Ver horarios</a></details><button type="button" onclick="fetch('/api/turno', {method:'POST'})">Tomar turno</button><a href="/baja" data-method="delete">Dar de baja</a>`),
  '/pediatria': page('<h1>Pediatría</h1>'),
  '/horarios': page('<h1>Horarios</h1><script>fetch("/api/horarios")</script>'),
};

const shared = sharedBrowser();
let shop: LocalServer;
let clinic: LocalServer;
let requests: string[] = [];
let outside: LocalServer;
let outsideRequests = 0;
const serve = (pages: Record<string, string>, extra: Record<string, () => [number, string, string]> = {}) =>
  localServer((request, response) => {
    const path = request.url!.split('?')[0]!;
    requests.push(`${request.method} ${path}`);
    if (path.startsWith('/api/')) return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"items":[{"price":10}]}');
    const custom = extra[path]?.();
    if (custom) return void response.writeHead(custom[0], { location: custom[1], 'content-type': 'text/html' }).end(custom[2]);
    const found = pages[path];
    response.writeHead(found === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(found ?? '');
  });

beforeAll(async () => {
  outside = await localServer((_request, response) => {
    outsideRequests += 1;
    response.writeHead(200, { 'content-type': 'application/xml' }).end('<urlset></urlset>');
  });
  shop = await serve(SHOP, {
    '/tienda/pedidos': () => [302, '/tienda/cuenta', ''],
    '/sitemap.xml': () => [200, '', `<urlset><url><loc>http://public.test/tienda/desde-el-mapa</loc></url><sitemap><loc>http://public.test:${shop.port}@otro.test:${outside.port}/mapa.xml</loc></sitemap></urlset>`],
  });
  clinic = await serve(CLINIC);
});
beforeEach(() => {
  requests = [];
});
afterAll(async () => {
  await shared.close();
  shop.close();
  outside.close();
  clinic.close();
});

const register = async (alias: string, baseUrl: string, routes?: string[]) => {
  await registerProperty({ alias, client: 'Cliente', accountId: '1', containerId: alias === 'tienda' ? '1' : '2', baseUrl });
  if (routes) await setContainerRole(alias, { roles: ['builder'], scope: { type: 'routes', routes } }, 'persona@ejemplo.com');
};
const run = (alias: string, input: Parameters<typeof inventoryRoutes>[1] = {}, options: Partial<NonNullable<Parameters<typeof inventoryRoutes>[2]>> = {}) =>
  inventoryRoutes(alias, input, { launchBrowser: shared.launcher, sources: async () => ({ paths: [], notReviewed: [] }), ...options });

it('rechaza una propiedad que no está registrada', async () => {
  await expect(run('nadie')).rejects.toThrow(/no está registrada/);
});

it('recorre la tienda, abre lo que solo muestra contenido y no pulsa ni deja escribir lo demás', async () => {
  await register('tienda', `http://public.test:${shop.port}/tienda`, ['/tienda/*']);
  const progress = vi.fn();
  const result = await run('tienda', { limit: 20 }, { progress, sources: async () => ({ paths: ['/tienda/pedidos', '/tienda/envios'], notReviewed: [] }) });
  const byPath = new Map(result.routes.map((route) => [route.path, route]));
  expect([...byPath.keys()]).toEqual(expect.arrayContaining(['/tienda', '/tienda/envios', '/tienda/ofertas', '/tienda/producto/:id', '/tienda/desde-el-mapa']));
  expect(result.needsSession).toEqual(['/tienda/pedidos']);
  expect(requests.filter((line) => !line.startsWith('GET'))).toEqual([]);
  expect(requests).not.toContain('GET /otra-area');
  expect(progress).toHaveBeenCalled();
  // Una dirección que solo empieza como la del sitio es de otro.
  expect(outsideRequests).toBe(0);

  const home = byPath.get('/tienda')!;
  expect(home.viewports).toEqual(['desktop', 'mobile']);
  expect(home.consent).toEqual(['accept', 'reject']);
  const labels = home.elements.map((element) => element.label);
  expect(labels).toEqual(expect.arrayContaining(['Comparar', 'Ofertas', 'Buscar en escritorio', 'Menú', 'Pagar']));
  expect(home.elements.find((element) => element.label === 'Buscar en escritorio')!.viewports).toEqual(['desktop']);
  expect(home.elements.find((element) => element.kind === 'form')).toMatchObject({ method: 'POST', action: '/api/pagar', fields: [{ name: 'tarjeta', type: 'text' }] });
  expect(home.notPressed.map((item) => item.label)).toEqual(expect.arrayContaining(['Vaciar', 'Pagar', 'Favorito']));
  expect(home.endpoints).toContainEqual(expect.objectContaining({ method: 'GET', path: '/api/catalogo', status: 200 }));
  expect(home.endpoints).toContainEqual(expect.objectContaining({ method: 'POST', path: '/api/favoritos', blocked: true, sent: [{ key: 'sku', type: 'texto' }] }));

  const products = result.routes.filter((route) => route.template === '/tienda/producto/:id');
  expect(products).toHaveLength(3);
  expect(products.filter((route) => route.sameAs)).toHaveLength(1);
});

it('en el consultorio abre pestañas y acordeones, y continúa donde quedó', async () => {
  await register('consultorio', `http://public.test:${clinic.port}/`);
  const first = await run('consultorio', { limit: 1 });
  expect(first.routes.map((route) => route.path)).toEqual(['/']);
  expect(first.total).toBeGreaterThan(1);
  expect(first.nextOffset).toBe(1);
  expect(first.routes[0]!.consent).toEqual(['accept']);
  expect(first.routes[0]!.notPressed.map((item) => item.label)).toContain('Tomar turno');

  requests = [];
  const second = await run('consultorio', { offset: 1, limit: 10 });
  expect(second.routes.map((route) => route.path)).toEqual(expect.arrayContaining(['/pediatria', '/horarios']));
  expect(second.nextOffset).toBeNull();
  expect(requests).not.toContain('GET /');
  expect(requests).not.toContain('GET /baja');
  expect(second.routes.find((route) => route.path === '/horarios')!.endpoints[0]).toMatchObject({ path: '/api/horarios', status: 200 });
});

it('con rutas pedidas revisa solo esas, y fuera del alcance las informa', async () => {
  await register('tienda', `http://public.test:${shop.port}/tienda`, ['/tienda/*']);
  const result = await run('tienda', { routes: ['/tienda/envios', 'https://ajeno.test/x', '/tienda/nada'] });
  expect(result.routes.map((route) => route.path)).toEqual(['/tienda/envios']);
  expect(result.skipped.map((item) => item.path)).toEqual(expect.arrayContaining(['https://ajeno.test/x', '/tienda/nada']));
});
