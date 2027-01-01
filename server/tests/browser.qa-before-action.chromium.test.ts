/** Un envío que el tag ya hizo al cargar la página no aprueba la prueba de una acción. Con navegador real. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'www.google-analytics.com']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { SENT_BEFORE_ACTION } from '../src/browser/qa-checks.js';
import { closeAllQaSessions, runLiveCheck } from '../src/browser/runner.js';
import type { QaSuiteItem } from '../src/browser/types.js';
import { explainLiveFailure } from '../src/catalog/validation/live-check.js';
import { classifyFailure } from '../src/qa/failure-classifier.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
beforeAll(async () => {
  site = await localServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<button>Enviar</button><script>
      window.dataLayer = [];
      const send = (name) => fetch('http://www.google-analytics.com/g/collect?v=2&tid=G-PRUEBA0001&en=' + name, { method: 'POST', mode: 'no-cors' }).catch(() => {});
      send('page_view');
      if (location.pathname === '/tarde') setTimeout(send, 150, 'generate_lead');
      else if (location.pathname === '/retrasado') addEventListener('load', () => setTimeout(send, 2000, 'generate_lead'));
      else if (location.pathname !== '/bien') send('generate_lead');
      document.querySelector('button').onclick = () => {
        if (!['/mal', '/tarde', '/retrasado'].includes(location.pathname)) setTimeout(send, 700, 'generate_lead');
      };
    </script>`);
  });
});
beforeEach(() => {
  vi.stubEnv('QA_TRACKING_GRACE_MS', '300');
  vi.stubEnv('QA_NETWORK_MATCH_TIMEOUT_MS', '2000');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});
afterAll(async () => {
  await shared.close();
  site.close();
});

const check = (path: string, item: Partial<QaSuiteItem>) =>
  runLiveCheck(
    {
      baseUrl: `http://public.test:${site.port}${path}`,
      item: {
        itemId: 'a',
        expectedEvent: '',
        taggingStyle: 'native',
        interactions: [{ type: 'click', selector: 'button' }],
        ...item,
      },
    },
    shared.launcher
  );
const lead = { platform: 'ga4' as const, event: 'generate_lead' };
const view = { platform: 'ga4' as const, event: 'page_view' };

it.each<[string, Partial<QaSuiteItem>]>([
  ['platformExpectations', { platformExpectations: [lead] }],
  ['junto a la vista de página', { platformExpectations: [view, lead] }],
  ['networkMatchAll', { networkMatchAll: ['/g/collect', 'en=generate_lead'] }],
  ['sin nombrar el evento', { isBase: false, platformExpectations: [{ platform: 'ga4', accountId: 'G-PRUEBA0001' }] }],
])('no aprueba un tag que solo dispara al cargar: %s', async (_name, item) => {
  const result = await check('/mal', item);
  expect(result).toMatchObject({ passed: false, error: expect.stringContaining(SENT_BEFORE_ACTION) });
  expect(classifyFailure(result, 1)).toMatchObject({
    action: 'in_review',
    reason: expect.stringContaining('Revisa su trigger'),
  });
  expect(explainLiveFailure(result)).toMatchObject({
    outcome: 'failed',
    reason: expect.stringContaining('al cargar la página'),
  });
});

it.each(['/tarde', '/retrasado'])('no aprueba un envío de la carga que sale después de cargar: %s', async (path) => {
  const result = await check(path, { platformExpectations: [lead] });
  expect(result).toMatchObject({ passed: false, error: expect.stringContaining(SENT_BEFORE_ACTION) });
});

it.each<[string, string, Partial<QaSuiteItem>]>([
  ['el envío sale con la acción', '/bien', { platformExpectations: [lead] }],
  ['sale al cargar y también con la acción', '/dos', { platformExpectations: [lead] }],
  ['la vista de página, aunque la prueba pulse algo', '/mal', { platformExpectations: [view] }],
  ['la vista de página por fragmentos', '/mal', { networkMatchAll: ['/g/collect', 'en=page_view'] }],
  ['un evento de la carga, sin acciones', '/mal', { platformExpectations: [lead], interactions: [] }],
  [
    'un evento de la carga con una espera',
    '/mal',
    { platformExpectations: [lead], interactions: [{ type: 'wait', ms: 100 }] },
  ],
])('sigue aprobando: %s', async (_name, path, item) => {
  const result = await check(path, item);
  expect(result.error).toBeUndefined();
  expect(result.passed).toBe(true);
});
