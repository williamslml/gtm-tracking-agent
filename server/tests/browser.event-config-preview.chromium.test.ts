/** La prueba previa en un sitio que ya envía por su cuenta un evento con el mismo nombre, con un navegador real. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { bundledSdkSource } from '../src/browser/bundled-sdk.js';
import { getSessionDataLayer, resetSessionsForTests, runEventConfigPreview } from '../src/browser/runner.js';
import type { EventConfigPreviewConfig } from '../src/browser/types.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });
vi.stubEnv('QA_TARGET_TIMEOUT_MS', '2000');

const shared = sharedBrowser();
const sdk = bundledSdkSource().replaceAll('</script', '<\\/script');
/** Lo que el sitio tiene publicado: el mismo id y el mismo nombre que la configuración que se prueba. */
const published = [
  { id: 'evt_cta', name: 'cta_click', trigger: 'click', selector: '#btn' },
  { id: 'pub_buy', name: 'add_to_cart', trigger: 'click', selector: '#btn', eventType: 'ecommerce' },
];
let site: LocalServer;
const served: string[] = [];

beforeAll(async () => {
  site = await localServer((request, response) => {
    served.push(`${request.method} ${request.url}`);
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><head><script>${sdk}</script><script>${JSON.stringify(published)}.forEach(function (c) { window.tracker.registerEvent(c); });</script></head>` +
          '<body><button id="btn" onclick="fetch(\'/api/compra\', { method: \'POST\' })">Comprar</button></body>'
      );
  });
});
afterEach(() => resetSessionsForTests());
afterAll(async () => {
  await shared.close();
  site.close();
});

const preview = (eventConfig: Record<string, unknown>, extra: Partial<EventConfigPreviewConfig> = {}) =>
  runEventConfigPreview(
    {
      baseUrl: `http://public.test:${site.port}/`,
      eventConfig,
      interactions: [{ type: 'click', selector: '#btn' }],
      expectedEvent: String(eventConfig.name),
      ...extra,
    },
    shared.launcher
  );

const own = { id: 'evt_cta', name: 'cta_click', trigger: 'click', selector: '#btn' };
const names = (entries: unknown[]) =>
  entries.map((entry) => (entry as { event_name?: string }).event_name).filter(Boolean);

describe('el sitio ya envía un evento con el mismo nombre', () => {
  it.each<[string, Record<string, unknown>]>([
    ['un selector que no existe', { ...own, selector: '#no-existe' }],
    [
      'un pageFilter de otra ruta',
      { ...own, filters: { pageFilter: { enabled: true, mode: 'include', matchType: 'exact', paths: ['/otra'] } } },
    ],
    [
      'un flujo cuyo segundo paso no ocurre',
      {
        id: 'evt_cta',
        name: 'cta_click',
        steps: [
          { trigger: 'click', selector: '#btn' },
          { trigger: 'click', selector: '#no-existe' },
        ],
      },
    ],
    [
      'un evento de ecommerce',
      { id: 'evt_buy', name: 'add_to_cart', trigger: 'click', selector: '#no-existe', eventType: 'ecommerce' },
    ],
  ])('no aprueba %s', async (_case, eventConfig) => {
    const result = await preview(eventConfig);

    expect(result.passed).toBe(false);
    expect(result.error).toContain('el sitio ya envía');
    expect(JSON.stringify(result)).not.toMatch(/qp[0-9a-f]{8}/);
    expect(names(result.observedDataLayer)).not.toContain(eventConfig.name);
  });

  it('aprueba la configuración que sí dispara y muestra solo lo suyo, con sus nombres', async () => {
    const result = await preview(own);

    expect(result.passed).toBe(true);
    expect(names(result.observedDataLayer).filter((name) => name === 'cta_click')).toHaveLength(1);
    expect(names(await getSessionDataLayer(result.sessionId)).filter((name) => name === 'cta_click')).toHaveLength(1);
    expect(JSON.stringify(await getSessionDataLayer(result.sessionId))).not.toMatch(/qp[0-9a-f]{8}/);
  });

  it('aprueba el aviso de un flujo vencido (otherwise)', async () => {
    const result = await preview(
      {
        id: 'evt_cta',
        name: 'cta_click',
        within: 1000,
        otherwise: { name: 'cta_abandon' },
        steps: [
          { trigger: 'click', selector: '#btn' },
          { trigger: 'click', selector: '#no-existe' },
        ],
      },
      {
        expectedEvent: 'cta_abandon',
        interactions: [
          { type: 'click', selector: '#btn' },
          { type: 'advance', ms: 5000 },
          { type: 'wait', ms: 1200 },
        ],
      }
    );

    expect(result.passed).toBe(true);
    expect(names(result.observedDataLayer)).toContain('cta_abandon');
    expect(JSON.stringify(result)).not.toMatch(/qp[0-9a-f]{8}/);
  });

  it('el rastro del SDK trae solo las decisiones de la configuración probada', async () => {
    const result = await preview({ ...own, when: [{ value: { source: 'fixed', value: 'a' }, equals: 'b' }] });

    expect(result.passed).toBe(false);
    expect(result.sdkTrace).toEqual([{ id: 'evt_cta', reason: 'when', detail: null }]);
  });

  it('con una respuesta simulada no llega nada al servidor y dice qué se respondió', async () => {
    served.length = 0;
    const result = await preview(own, {
      interactions: [
        { type: 'click', selector: '#btn' },
        { type: 'wait', ms: 300 },
      ],
      simulate: [{ path: '/api/compra', outcome: 'rejected' }],
    });

    expect(result.passed).toBe(true);
    expect(result.requests).toContainEqual(
      expect.objectContaining({ method: 'POST', status: 200, simulated: 'rejected' })
    );
    expect(served.filter((line) => line.startsWith('POST'))).toEqual([]);
  });
});
