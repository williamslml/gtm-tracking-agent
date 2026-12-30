/** Una página que se cuelga no deja la revisión esperando: se cierra y se dice qué pasó. Con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { scanGtmContainers } from '../src/browser/container-scan.js';
import { observePage } from '../src/browser/page-observer.js';
import { createExplorer } from '../src/browser/route-explorer.js';
import { findElement, runEventConfigPreview, runLiveCheck } from '../src/browser/runner.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
const HANG = 'for (;;) {}';
beforeAll(async () => {
  site = await localServer((request, response) => {
    const body =
      request.url === '/carga'
        ? `<h1>Hola</h1><script>setTimeout(() => { ${HANG} }, 50)</script>`
        : `<button onclick="dataLayer = [{ event: 'clic' }]; setTimeout(() => { ${HANG} }, 0)">Pulsar</button>`;
    response.writeHead(200, { 'content-type': 'text/html' }).end(body);
  });
});
beforeEach(() => {
  vi.stubEnv('QA_PAGE_HANG_MS', '6000');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '0');
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await shared.close();
  site.close();
});
const url = (path = '/') => `http://public.test:${site.port}${path}`;
const click = [{ type: 'click' as const, selector: 'button' }];

it('en una prueba, el resultado dice que la página dejó de responder', async () => {
  const live = await runLiveCheck(
    { baseUrl: url(), item: { itemId: 'a', expectedEvent: 'clic', interactions: click } },
    shared.launcher
  );
  expect(live).toMatchObject({ passed: false, error: expect.stringMatching(/dejó de responder/) });
  const preview = await runEventConfigPreview(
    {
      baseUrl: url(),
      eventConfig: { id: 'x', name: 'Otro', eventType: 'custom', trigger: 'click', selector: 'button', parameters: [] },
      interactions: click,
      expectedEvent: 'Otro',
    },
    shared.launcher
  );
  expect(preview).toMatchObject({ passed: false, error: expect.stringMatching(/dejó de responder/) });
});

it('al buscar, observar, detectar o recorrer, también', async () => {
  const launchBrowser = shared.launcher;
  await expect(findElement(url('/carga'), 'Hola', 'single', launchBrowser)).rejects.toThrow(/dejó de responder/);
  await expect(observePage(url(), click, { launchBrowser })).rejects.toThrow(/dejó de responder/);
  expect(await scanGtmContainers([url('/carga')], { launchBrowser })).toMatchObject([
    { error: expect.stringMatching(/dejó de responder/) },
  ]);
  const explorer = await createExplorer(await launchBrowser(), 'desktop', 'accept');
  expect(await explorer.visit(url('/carga'), () => true)).toEqual({ skipped: 'dejó de responder' });
  await explorer.close();
});
