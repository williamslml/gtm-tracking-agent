/** El QA de los pendientes con respuestas simuladas: éxito y error se prueban y nada llega al servidor. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});
// La vista previa pide gtm.js a Google: aquí el sitio envía los eventos solo.
vi.mock('../src/browser/route-interceptor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/route-interceptor.js')>()),
  installGtmPreview: vi.fn().mockResolvedValue({ missing: () => [], check: (result: unknown) => result }),
}));

import { closeAllQaSessions } from '../src/browser/sessions.js';
import { getPendingItem, registerPendingItem } from '../src/gtm/pending-items.js';
import { runQa } from '../src/qa/service.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, type LocalServer } from './helpers/browser.js';
import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const PAGE = `<!doctype html><body><button id="send">Enviar</button><script>
  window.dataLayer = [];
  document.getElementById('send').onclick = () =>
    fetch('/api/alta', { method: 'POST' }).then((response) => window.dataLayer.push({ event: response.ok ? 'alta_ok' : 'alta_error' }));
</script></body>`;

let site: LocalServer;
let posts = 0;
beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.method === 'POST') {
      posts++;
      return void response.writeHead(200).end('{}');
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
});
afterAll(async () => {
  await closeAllQaSessions();
  site.close();
});

it('prueba el éxito y el error simulados, y la evidencia queda marcada como simulada', async () => {
  const container = await registerTestProperty('sitio');
  const events = [
    ['alta_ok', 'success'],
    ['alta_error', 'error'],
  ] as const;
  const ids: string[] = [];
  for (const [event, outcome] of events) {
    const tag = container.addTag({
      name: event,
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: event }],
    });
    const { id } = await registerPendingItem(
      'sitio',
      container.workspace().workspaceId,
      { entityType: 'tag', entityId: tag.tagId!, entityName: event },
      {
        baseUrl: `http://public.test:${site.port}/`,
        interactions: [{ type: 'click', selector: '#send' }],
        expectedEvent: event,
        simulate: [{ path: '/api/alta', outcome }],
      }
    );
    ids.push(id);
  }

  const { items } = await runQa('sitio');

  expect(items.map((item) => item.status)).toEqual(['approved', 'approved']);
  for (const id of ids)
    expect((await getPendingItem(id)).evidence).toEqual([
      expect.objectContaining({ status: 'passed', response: 'simulated' }),
    ]);
  expect(posts).toBe(0);
  expect(fakeGtm.writes().filter((call) => /publish/i.test(call))).toEqual([]);
});
