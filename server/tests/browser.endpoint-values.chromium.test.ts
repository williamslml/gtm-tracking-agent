/** Ningún valor de lo enviado o recibido llega al resultado, salvo los campos de resultado. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { observePage } from '../src/browser/page-observer.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const SECRETS = [
  'SECRETO_ENVIADO',
  'SECRETO_QUERY',
  'SECRETO_CABECERA',
  'SECRETO_COOKIE',
  'SECRETO_STORAGE',
  'SECRETO_RECIBIDO',
  'SECRETO_ANIDADO',
  'ana@ejemplo.com',
  '45879632',
  'Ana',
  'Quispe',
  'SECRETO_FORM',
  'SECRETO_TEXTO',
];

const PAGE = `<!doctype html><html><body><script>
  localStorage.setItem('session', 'SECRETO_STORAGE'); document.cookie = 'sid=SECRETO_COOKIE';
  // Al cargar: mientras se repiten acciones, las escrituras no llegan al servidor.
  (async () => {
    await fetch('/api/pedidos/45879632?token=SECRETO_QUERY', { method: 'POST', headers: { 'x-auth': 'SECRETO_CABECERA', 'content-type': 'application/json' }, body: JSON.stringify({ status: 'SECRETO_ENVIADO', nombre: 'Ana Quispe' }) });
    await fetch('/api/form', { method: 'POST', body: new URLSearchParams({ clave: 'SECRETO_FORM' }) });
    await fetch('/api/texto', { method: 'POST', body: 'SECRETO_TEXTO' });
  })();
</script></body></html>`;

const RESPONSE = JSON.stringify({
  success: false,
  status: 'error',
  message: 'El cliente Ana Quispe (ana@ejemplo.com, 45879632) no tiene saldo',
  token: 'SECRETO_RECIBIDO',
  data: { profile: { status: 'SECRETO_ANIDADO', message: 'SECRETO_ANIDADO' } },
  items: [{ code: 'SECRETO_ANIDADO' }],
});

const shared = sharedBrowser();
let site: LocalServer;
beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.url === '/api/texto')
      return void response.writeHead(200, { 'content-type': 'text/plain' }).end('SECRETO_TEXTO');
    if (request.url?.startsWith('/api/'))
      return void response
        .writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'k=SECRETO_COOKIE' })
        .end(RESPONSE);
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
});
afterAll(async () => {
  await shared.close();
  site.close();
});

it('el resultado trae clave y tipo, y el valor solo del resultado', async () => {
  const seen = await observePage(`http://public.test:${site.port}/`, [], { launchBrowser: shared.launcher });
  const text = JSON.stringify(seen);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  const order = seen.requests.find((item) => item.url.endsWith('/api/pedidos/:id'))!;
  expect(order.sent).toEqual([
    { key: 'status', type: 'texto' },
    { key: 'nombre', type: 'texto' },
  ]);
  expect(order.received).toContainEqual({ key: 'success', type: 'sí o no', value: false });
  expect(order.received!.find((field) => field.key === 'message')!.value).toMatch(/no tiene saldo/);
  expect(seen.requests.find((item) => item.url.endsWith('/api/form'))!.sent).toEqual([{ key: 'clave', type: 'texto' }]);
});
