/** Lo que mira el sitio publicado no manda tráfico real a las plataformas ni escribe en el sitio. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  const { TRAFFIC_HOSTS } = await import('./helpers/traffic-hosts.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), TRAFFIC_HOSTS);
});

import { scanGtmContainers } from '../src/browser/container-scan.js';
import { gotoPublicUrl, newGuardedContext } from '../src/browser/navigation-guard.js';
import { findElement, runLiveCheck } from '../src/browser/runner.js';
import { checkSdkInBrowser } from '../src/browser/sdk-check.js';
import { REACHABLE } from './helpers/traffic-hosts.js';
import {
  baseUrl,
  click,
  expectBrowsersClosed,
  expectNothingSent,
  launcher,
  received,
  shared,
  siteWrites,
} from './helpers/traffic-site.js';

it('control: sin la guarda, cada mecanismo sí llega a la plataforma', async () => {
  const browser = await shared.launcher();
  const context = await newGuardedContext(browser);
  const page = await context.newPage();
  await gotoPublicUrl(page, baseUrl);
  const arrived = () => received.map((line) => line.replace(/:\d+/, '').split('?')[0]);
  await expect.poll(arrived, { timeout: 15_000 }).toEqual(expect.arrayContaining(REACHABLE));
  await browser.close();
});

describe('ningún envío llega a las plataformas', () => {
  it('revisión de un evento publicado: tampoco envía nada al sitio', async () => {
    const result = await runLiveCheck(
      { baseUrl, item: { itemId: 'a', expectedEvent: 'clic_cta', interactions: click } },
      launcher
    );
    expect(result.passed).toBe(true);
    await expectBrowsersClosed();
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('búsqueda de un elemento', async () => {
    const result = await findElement(baseUrl, 'Quiero una demo', 'single', launcher);
    expect(result.exactMatch?.visibleText).toBe('Quiero una demo');
    await expectBrowsersClosed(result);
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('detección de contenedores', async () => {
    const [page] = await scanGtmContainers([baseUrl], { launchBrowser: launcher });
    expect(page).toMatchObject({ path: '/', containerIds: ['GTM-PRUEBA1'] });
    expect(page!.error).toBeUndefined();
    expect(page!.platforms).toContainEqual({ platform: 'ga4', id: 'G-PRUEBA0001' });
    await expectBrowsersClosed();
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('comprobación del SDK', async () => {
    const expected = {
      url: 'https://cdn.jsdelivr.net/npm/@prueba/sdk@2.0.0/tracking-sdk.min.js',
      integrity: 'sha384-x',
      version: '2.0.0',
    };
    expect((await checkSdkInBrowser({ baseUrl, expected }, { launchBrowser: launcher })).problem).toBe('not-loaded');
    await expectBrowsersClosed();
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });
});
