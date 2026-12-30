/** Mirar qué guarda, pide y recibe una página, y qué cambia al repetir una acción. Con navegador real. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { observePage } from '../src/browser/page-observer.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const PAGE = `<!doctype html><html><head><script>
  localStorage.setItem('user', JSON.stringify({ balance: 10, token: 'secreto-123', groups: [4], profile: { email: 'ana@ejemplo.com' } }));
  localStorage.setItem('theme', 'oscuro');
  sessionStorage.setItem('visits', '3');
  document.cookie = 'promo=verano';
  window.dataLayer = [{ event: 'gtm.js' }, { event: 'page_ready' }];
  fetch('/api/config?token=abc');
  async function pay() {
    await fetch('/api/pay?card=4111', { method: 'POST', body: '{}' });
    const user = JSON.parse(localStorage.getItem('user'));
    user.balance = 60;
    localStorage.setItem('user', JSON.stringify(user));
    sessionStorage.setItem('last_amount', '50');
    document.cookie = 'paid=1';
    history.pushState({}, '', '/gracias');
    window.postMessage({ type: 'PAYMENT_DONE', amount: 50, card: '4111' }, '*');
    window.dataLayer.push({ event: 'pago_ok' });
    const toast = document.createElement('div');
    toast.setAttribute('role', 'alert');
    toast.textContent = 'Recarga exitosa';
    document.body.appendChild(toast);
  }
</script></head><body><button id="pay" onclick="pay()">Pagar</button></body></html>`;

const shared = sharedBrowser();
let site: LocalServer;
/** Una página que pone datos de la persona en todo lo que el observador describe. */
const PERSONAL = `<!doctype html><button onclick="
  localStorage.setItem('carrito_45879632', '{&quot;ana@mail.com&quot;:{&quot;total&quot;:1}}');
  document.cookie = 'visita_45879632=1';
  history.pushState({}, '', '/clientes/45879632?correo=ana@mail.com');
  postMessage({ type: 'login:ana@mail.com', 'ana@mail.com': 1 }, '*');
  dataLayer = [{ event: 'bienvenida_45879632' }];
  const aviso = document.createElement('div');
  aviso.dataset.cliente = 'ana@mail.com';
  aviso.className = 'toast';
  aviso.textContent = 'Listo, Ana Paredes. Escribimos a ana@mail.com sobre el pedido 45879632';
  document.body.append(aviso);
">Entrar</button>`;
let requests: string[] = [];
beforeAll(async () => {
  site = await localServer((request, response) => {
    requests.push(`${request.method} ${request.url!.split('?')[0]}`);
    if (request.url?.startsWith('/api/'))
      return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    const body = request.url?.startsWith('/personal')
      ? PERSONAL
      : request.url === '/carga'
        ? `<script>fetch('/api/visita', { method: 'POST', body: '{}' })</script>`
        : request.url === '/aviso-al-cargar'
          ? `<body><script>addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('beforeend', '<div role="status">Usamos cookies</div>'))</script><button id="ir" onclick="location.href='/con-error'">Ir</button>`
          : request.url === '/con-error'
            ? `<body><script>setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<div role="alert">Pago rechazado</div>'), 100)</script>`
            : PAGE;
    response.writeHead(200, { 'content-type': 'text/html' }).end(body);
  });
});
afterAll(async () => {
  await shared.close();
  site.close();
});
const url = () => `http://public.test:${site.port}/`;
const paid = [{ path: '/api/pay', outcome: 'success' as const, body: '{"ok":true}' }];

it('sin acciones dice qué guarda y qué pide la página, sin mostrar ningún valor', async () => {
  const seen = await observePage(url(), [], { launchBrowser: shared.launcher });
  expect(seen.stored.localStorage).toContainEqual({
    key: 'user',
    paths: [
      { path: 'balance', type: 'número' },
      { path: 'token', type: 'texto' },
      { path: 'groups.length', type: 'número' },
      { path: 'groups[0]', type: 'número' },
      { path: 'profile.email', type: 'texto' },
    ],
  });
  expect(seen.stored.localStorage).toContainEqual({ key: 'theme', paths: [] });
  expect(seen.stored.sessionStorage).toEqual([{ key: 'visits', paths: [] }]);
  expect(seen.stored.cookies).toEqual(['promo']);
  expect(seen.requests).toEqual([
    {
      when: 'al cargar',
      method: 'GET',
      url: `http://public.test:${site.port}/api/config`,
      status: 200,
      count: 1,
      received: [{ key: 'ok', type: 'sí o no', value: true }],
    },
  ]);
  expect(seen.dataLayerEvents).toEqual(['page_ready']);
  expect(seen.changes).toEqual([]);
  const text = JSON.stringify(seen);
  for (const secret of ['secreto-123', 'ana@ejemplo.com', 'oscuro', 'verano', 'token=abc'])
    expect(text).not.toContain(secret);
  expect(shared.openLaunches()).toBe(0);
});

it('con una acción dice qué cambió: el dato que subió, la ruta, el pedido, el mensaje y el aviso', async () => {
  requests = [];
  const seen = await observePage(url(), [{ type: 'click', selector: '#pay' }], {
    launchBrowser: shared.launcher,
    simulate: paid,
  });
  // La respuesta simulada se contesta en el navegador: la escritura no llega al sitio.
  expect(requests).not.toContain('POST /api/pay');
  expect(seen.changes).toEqual(
    expect.arrayContaining([
      { where: 'localStorage', key: 'user', change: 'cambió', paths: [{ path: 'balance', change: 'subió' }] },
      { where: 'sessionStorage', key: 'last_amount', change: 'nuevo', paths: [] },
      { where: 'cookie', key: 'paid', change: 'nuevo', paths: [] },
    ])
  );
  expect(seen.changes).toHaveLength(3);
  expect(seen.routeChanges).toEqual(['/gracias']);
  expect(seen.endUrl).toBe(`http://public.test:${site.port}/gracias`);
  expect(seen.requests).toContainEqual({
    when: 'tras las acciones',
    method: 'POST',
    url: `http://public.test:${site.port}/api/pay`,
    status: 200,
    count: 1,
    simulated: 'success',
    received: [{ key: 'ok', type: 'sí o no', value: true }],
  });
  expect(seen.messages).toEqual([
    { origin: `http://public.test:${site.port}`, type: 'PAYMENT_DONE', keys: ['type', 'amount', 'card'], count: 1 },
  ]);
  expect(seen.dataLayerEvents).toEqual(['page_ready', 'pago_ok']);
  expect(seen.appeared).toEqual([{ kind: 'aviso', selector: '[role="alert"]', text: 'Recarga exitosa' }]);
  expect(JSON.stringify(seen)).not.toContain('4111');
});

it('describe lo que pasó sin los datos de la persona que el sitio pone en nombres, rutas y avisos', async () => {
  const seen = await observePage(`${url()}personal?correo=ana@mail.com`, [{ type: 'click', selector: 'button' }], {
    launchBrowser: shared.launcher,
  });
  expect(JSON.stringify(seen)).not.toMatch(/ana|paredes|45879632/i);
  expect(seen).toMatchObject({
    startUrl: `http://public.test:${site.port}/personal`,
    endUrl: `http://public.test:${site.port}/clientes/:id`,
    routeChanges: ['/clientes/:id'],
    dataLayerEvents: ['bienvenida_{id}'],
    messages: [{ type: 'login:[correo]' }],
  });
  expect(seen.stored.localStorage).toContainEqual({
    key: 'carrito_{id}',
    paths: [{ path: '[correo]', type: 'número' }],
  });
  expect(seen.stored.cookies).toContain('visita_{id}');
  expect(seen.appeared).toEqual([{ kind: 'aviso', selector: '[data-cliente]', text: expect.any(String) }]);
});

it('al repetir una acción, lo que escribe no llega al sitio y se informa como bloqueado', async () => {
  requests = [];
  const seen = await observePage(url(), [{ type: 'click', selector: '#pay' }], { launchBrowser: shared.launcher });
  expect(requests.filter((line) => !line.startsWith('GET'))).toEqual([]);
  expect(seen.requests).toContainEqual({
    when: 'tras las acciones',
    method: 'POST',
    url: `http://public.test:${site.port}/api/pay`,
    status: null,
    blocked: true,
    count: 1,
  });
});

it('al cargar, el sitio escribe como con cualquier visita', async () => {
  requests = [];
  const seen = await observePage(`${url()}carga`, [], { launchBrowser: shared.launcher });
  expect(requests).toContain('POST /api/visita');
  expect(seen.requests).toContainEqual(expect.objectContaining({ when: 'al cargar', method: 'POST', status: 200 }));
});

it('si una acción no se puede repetir lo dice, y entrega lo observado hasta ahí', async () => {
  const seen = await observePage(url(), [{ type: 'click', selector: '#no-existe' }], {
    launchBrowser: shared.launcher,
  });
  expect(seen.notes.join(' ')).toMatch(/No se pudo repetir una acción \(click\)/);
  expect(seen.stored.localStorage.map((item) => item.key)).toContain('user');
  expect(shared.openLaunches()).toBe(0);
}, 120_000);

it('los avisos de la página que carga una acción no se recortan con los de la anterior', async () => {
  const seen = await observePage(`${url()}aviso-al-cargar`, [{ type: 'click', selector: '#ir' }], {
    launchBrowser: shared.launcher,
  });
  expect(seen.appeared).toEqual([{ kind: 'aviso', selector: '[role="alert"]', text: 'Pago rechazado' }]);
});
