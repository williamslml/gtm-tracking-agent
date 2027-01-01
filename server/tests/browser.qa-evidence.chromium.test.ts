/** La prueba saca sola la captura al pasar, con un navegador real. */
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});
vi.mock('../src/browser/route-interceptor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/route-interceptor.js')>()),
  installGtmPreview: vi.fn().mockResolvedValue({ missing: () => [], check: (result: unknown) => result }),
}));

import type { QaEvidenceResult, QaItemSetup } from '../src/browser/qa-evidence.js';
import { resetSessionsForTests, runQaSuite } from '../src/browser/runner.js';
import type { QaSuiteItem } from '../src/browser/types.js';
import { evidenceFolder } from '../src/store/evidence.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });
vi.stubEnv('QA_TARGET_TIMEOUT_MS', '1500');

const shared = sharedBrowser();
let site: LocalServer;
let posts = 0;

const PAGE = `<!doctype html><head><meta name="viewport" content="width=device-width"></head><body>
<button id="btn" onclick="window.dataLayer.push({event:'clic', ancho: innerWidth, tactil: navigator.maxTouchPoints > 0, agente: /Android.*Mobile/.test(navigator.userAgent)})">Comprar</button>
<a id="go" href="/gracias" onclick="window.dataLayer.push({event:'salida'})">Ir</a>
<button id="send" onclick="fetch('/api/alta',{method:'POST'}).then(function(r){return r.json()}).then(function(j){window.dataLayer.push({event:'alta', ok:j.ok})})">Enviar</button>
<script>window.dataLayer=window.dataLayer||[];if(location.search==='?solo')window.dataLayer.push({event:'vista'})</script></body>`;

beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.method === 'POST') {
      posts++;
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":"real"}');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
});
afterEach(() => resetSessionsForTests());
afterAll(async () => {
  await shared.close();
  site.close();
});

async function qa(item: Partial<QaSuiteItem & QaItemSetup> & { expectedEvent: string }, path = '/') {
  const [result] = await runQaSuite(
    {
      baseUrl: `http://public.test:${site.port}${path}`,
      authorizationCode: 'a',
      environmentId: '1',
      items: [{ itemId: 'i', interactions: [], ...item }],
    },
    shared.launcher
  );
  return result as QaEvidenceResult;
}

const click = (selector: string) => [{ type: 'click' as const, selector }];
const isJpeg = (path: string) => readFileSync(path).subarray(0, 2).toString('hex') === 'ffd8';

describe('evidencia del QA', () => {
  it('al pasar captura el elemento, pequeño, en la carpeta de evidencias', async () => {
    const result = await qa({ expectedEvent: 'clic', interactions: click('#btn') });
    expect(result.passed).toBe(true);
    expect(result.context).toMatchObject({
      route: '/',
      viewport: 'desktop',
      response: 'none',
      screenshot: { of: 'element' },
    });
    expect(dirname(result.context!.screenshot!.path)).toBe(evidenceFolder());
    expect(isJpeg(result.context!.screenshot!.path)).toBe(true);
  });

  it('si el clic cambia de página, conserva la del elemento y la ruta donde ocurrió', async () => {
    const result = await qa({ expectedEvent: 'salida', interactions: click('#go') });
    expect(result.passed).toBe(true);
    expect(result.context).toMatchObject({ route: '/', screenshot: { of: 'element' } });
  });

  it('sin elemento captura la página', async () => {
    const result = await qa({ expectedEvent: 'vista' }, '/?solo');
    expect(result.context!.screenshot!.of).toBe('page');
    expect(result.context!.route).toBe('/');
  });

  it('si no pasa no hay captura', async () => {
    const result = await qa({ expectedEvent: 'nunca', interactions: click('#btn') });
    expect(result.passed).toBe(false);
    expect(result.context!.screenshot).toBeUndefined();
  });

  it('en teléfono emula también el táctil y el agente de usuario', async () => {
    const result = await qa({ expectedEvent: 'clic', interactions: click('#btn'), viewport: 'mobile' });
    expect(result.observedDataLayer).toContainEqual(
      expect.objectContaining({ ancho: 390, tactil: true, agente: true })
    );
    expect(result.context!.viewport).toBe('mobile');
  });

  it('distingue la respuesta real de la simulada, que no llega al servidor', async () => {
    const real = await qa({ expectedEvent: 'alta', interactions: click('#send') });
    expect(real.context!.response).toBe('real');
    const before = posts;
    const simulated = await qa({
      expectedEvent: 'alta',
      interactions: click('#send'),
      simulate: [{ path: '/api/alta', outcome: 'custom', body: '{"ok":"inventada"}' }],
    });
    expect(simulated.observedDataLayer).toContainEqual(expect.objectContaining({ ok: 'inventada' }));
    expect(simulated.context!.response).toBe('simulated');
    expect(posts).toBe(before);
    // Una regla que no coincide no simuló nada: el pedido llegó al servidor.
    const missed = await qa({
      expectedEvent: 'alta',
      interactions: click('#send'),
      simulate: [{ path: '/api/otra', outcome: 'success' }],
    });
    expect(missed.context!.response).toBe('real');
  });
});
