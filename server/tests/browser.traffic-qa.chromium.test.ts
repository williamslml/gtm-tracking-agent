/** El QA de los pendientes no manda tráfico real a las plataformas, y encuentra lo que la página envió. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  const { TRAFFIC_HOSTS } = await import('./helpers/traffic-hosts.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), TRAFFIC_HOSTS);
});

import { runPairedQaSuite, runQaSuite } from '../src/browser/runner.js';
import { PLATFORMS } from './helpers/traffic-hosts.js';
import {
  baseUrl,
  click,
  environment,
  expectBrowsersClosed,
  expectNothingSent,
  launcher,
  siteWrites,
} from './helpers/traffic-site.js';

describe('ningún envío llega a las plataformas', () => {
  it('QA de un pendiente: corta los envíos y los deja como evidencia; el sitio funciona normal', async () => {
    const interactions = [{ type: 'click' as const, selector: '#worker-listo' }, ...click];
    const [result] = await runQaSuite(
      { baseUrl, ...environment, items: [{ itemId: 'a', expectedEvent: 'clic_cta', interactions }] },
      launcher
    );
    expect(result!.passed).toBe(true);
    expect(result!.liveTraffic!.blockedPlatformHits.map((hit) => new URL(hit.url).hostname)).toEqual(
      expect.arrayContaining(PLATFORMS)
    );
    expect(result!.liveTraffic!.blockedSiteRequests).toEqual([]);
    expect(result!.tracking!.hits.map((hit) => hit.platform)).toEqual(
      expect.arrayContaining(['ga4', 'google_ads', 'floodlight', 'meta', 'linkedin', 'x_ads', 'bing_uet'])
    );
    await expectBrowsersClosed(result!);
    await expectNothingSent();
    expect(siteWrites).toContain('POST /api/al-cargar');
  });

  it.each([
    ['un beacon', 'en=page_view'],
    ['un envío con cuerpo', '/api/v2/pixel'],
    ['una imagen', 'pid=12345'],
    ['un script', 'viewthroughconversion'],
  ])('%s cuenta como un solo envío', async (_kind, fragment) => {
    const item = { itemId: 'a', expectedEvent: '', interactions: [], networkMatch: [fragment], expectHits: 1 };
    const [result] = await runQaSuite({ baseUrl, ...environment, items: [item] }, launcher);
    expect(result!.error).toBeUndefined();
    expect(result).toMatchObject({ passed: true, hitCount: 1 });
    await expectBrowsersClosed(result!);
  });

  it('un QA que falla no culpa a la página por los cortes de la guarda', async () => {
    vi.stubEnv('QA_TARGET_TIMEOUT_MS', '1000');
    const [result] = await runQaSuite(
      { baseUrl, ...environment, items: [{ itemId: 'a', expectedEvent: 'no_existe', interactions: [] }] },
      launcher
    );
    expect(result!.passed).toBe(false);
    expect(result!.error).not.toMatch(/BLOCKED_BY_CLIENT|envío a la plataforma falló|se cortaron/);
    expect([...result!.pageErrors!, ...result!.failedRequests!].join()).not.toContain('BLOCKED_BY_CLIENT');
    await expectBrowsersClosed(result!);
  });

  it('un envío que sale justo cuando la página navega también se corta y se ve', async () => {
    const item = {
      itemId: 'a',
      expectedEvent: '',
      interactions: [{ type: 'click' as const, selector: '#ir' }],
      platformExpectations: [{ platform: 'ga4' as const, event: 'salida' }],
    };
    const [result] = await runQaSuite({ baseUrl, ...environment, items: [item] }, launcher);
    expect(result!.error).toBeUndefined();
    expect(result!.passed).toBe(true);
    await expectBrowsersClosed(result!);
    await expectNothingSent();
  });

  it('el QA encuentra el evento de un clic que cambia de página, solo una vez y también entre dos contenedores', async () => {
    const item = {
      expectedEvent: 'salida',
      expectHits: 1,
      interactions: [
        { type: 'click' as const, selector: '#ir' },
        { type: 'wait' as const, ms: 200 },
      ],
    };
    const single = await runQaSuite({ baseUrl, ...environment, items: [{ ...item, itemId: 'a' }] }, launcher);
    const paired = await runPairedQaSuite(
      {
        baseUrl,
        containerConfigs: { 'GTM-PRUEBA1': environment },
        emitter: { ...item, itemId: 'a' },
        receiver: { ...item, itemId: 'b' },
      },
      launcher
    );
    expect([...single, ...paired].map((result) => result.error)).toEqual([undefined, undefined, undefined]);
    await expectBrowsersClosed(...single, ...paired);
  });

  it('un evento de la página anterior no aprueba una prueba que abre otra con goto', async () => {
    vi.stubEnv('QA_TARGET_TIMEOUT_MS', '1000');
    const item = {
      itemId: 'a',
      expectedEvent: 'clic_cta',
      interactions: [...click, { type: 'goto' as const, url: new URL('/gracias', baseUrl).href }],
    };
    const [result] = await runQaSuite({ baseUrl, ...environment, items: [item] }, launcher);
    expect(result!.passed).toBe(false);
    await expectBrowsersClosed(result!);
  });

  it('QA cruzado entre dos contenedores', async () => {
    const item = { expectedEvent: 'clic_cta', interactions: click };
    const results = await runPairedQaSuite(
      {
        baseUrl,
        containerConfigs: { 'GTM-PRUEBA1': environment },
        emitter: { ...item, itemId: 'a' },
        receiver: { ...item, itemId: 'b' },
      },
      launcher
    );
    expect(results.map((result) => result.passed)).toEqual([true, true]);
    await expectBrowsersClosed(...results);
    await expectNothingSent();
    expect(siteWrites).toContain('POST /api/al-cargar');
  });
});
