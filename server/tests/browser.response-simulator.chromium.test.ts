/** Respuestas inventadas dentro del navegador: el servidor del sitio no recibe el pedido. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { observePage } from '../src/browser/page-observer.js';
import type { SimulationRule } from '../src/browser/simulation-types.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const PAGE = `<!doctype html><html><body><button id="book">Reservar</button><script>
  document.getElementById('book').onclick = async () => {
    let text;
    try {
      const response = await fetch('/api/citas?doc=45879632', { method: 'POST', body: JSON.stringify({ paciente: 'Rosa Quispe' }) });
      text = response.status + ' ' + (await response.text());
    } catch (error) {
      text = 'sin conexion';
    }
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: /sin conexion/.test(text) ? 'sin_red' : /"success":false/.test(text) ? 'cita_error' : /"success":true/.test(text) ? 'cita_ok' : 'cita_otra' });
  };
</script></body></html>`;

const shared = sharedBrowser();
let site: LocalServer;
let received: string[] = [];
beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.url?.startsWith('/api/')) {
      received.push(request.method ?? '');
      return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"success":true}');
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
});
beforeEach(() => {
  received = [];
});
afterAll(async () => {
  await shared.close();
  site.close();
});

const run = (rules: SimulationRule[]) =>
  observePage(
    `http://public.test:${site.port}/`,
    [
      { type: 'click', selector: '#book' },
      { type: 'wait', ms: 500 },
    ],
    { launchBrowser: shared.launcher, simulate: rules }
  );

it.each([
  ['success', 'cita_ok', 200],
  ['error', 'cita_error', 500],
  ['rejected', 'cita_error', 200],
  ['empty', 'cita_otra', 200],
] as const)('%s: la página ve la respuesta inventada y nada llega al servidor', async (outcome, event, status) => {
  const seen = await run([{ path: '/api/citas', method: 'post', outcome }]);
  expect(seen.dataLayerEvents).toEqual([event]);
  expect(seen.requests).toEqual([expect.objectContaining({ method: 'POST', status, simulated: outcome })]);
  expect(received).toEqual([]);
});

it('sin conexión y respuesta propia', async () => {
  expect((await run([{ path: '/api/*', outcome: 'offline' }])).dataLayerEvents).toEqual(['sin_red']);
  expect(
    (await run([{ path: '/api/citas', outcome: 'custom', status: 409, body: '{"success":false}' }])).dataLayerEvents
  ).toEqual(['cita_error']);
  expect((await run([{ path: '/api/citas', outcome: 'slow' }])).dataLayerEvents).toEqual([]);
  expect(received).toEqual([]);
});

it('rechaza más de 10 reglas y estados que redirigirían fuera de la simulación', async () => {
  await expect(run(Array.from({ length: 11 }, () => ({ path: '/x', outcome: 'success' as const })))).rejects.toThrow(
    /10/
  );
  await expect(run([{ path: '/x', outcome: 'custom', status: 302 }])).rejects.toThrow(/status/);
});
