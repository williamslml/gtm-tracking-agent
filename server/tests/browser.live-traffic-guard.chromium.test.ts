/**
 * Guarda de tráfico de la validación en vivo con un navegador REAL
 * (browser/live-traffic-guard.ts): el hit de la plataforma se captura y se
 * verifica, pero NUNCA llega a la plataforma; y el envío del formulario nunca
 * llega al sitio. Sin salida a internet: `public.test` es el sitio y
 * las plataformas se resuelven a un servidor local que cuenta lo que le llega (tiene
 * que quedar en cero). LinkedIn está porque los de Google y Meta van en la lista HSTS del
 * navegador y no llegarían ni sin la guarda.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const LOCAL_HOSTS = new Set(['public.test', 'www.google-analytics.com', 'px.ads.linkedin.com']);

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/ssrf-guard.js')>();
  const isLocal = (url: string) => {
    try {
      return LOCAL_HOSTS.has(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  return {
    ...real,
    assertPublicHttpUrl: async (url: string) => {
      if (isLocal(url)) return;
      await real.assertPublicHttpUrl(url);
    },
    resolvePublicAddresses: async (hostname: string) =>
      LOCAL_HOSTS.has(hostname) ? [{ address: '127.0.0.1', family: 4 }] : real.resolvePublicAddresses(hostname),
  };
});

import { gotoPublicUrl, newGuardedContext } from '../src/browser/navigation-guard.js';
import { closeAllQaSessions, runLiveCheck } from '../src/browser/runner.js';
import { REAL_BROWSER_TIMEOUT_MS, sharedBrowser } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });
const shared = sharedBrowser();
const { launcher } = shared;

let siteServer: Server;
let platformServer: Server;
let siteOrigin: string;
let platformPort: number;
let platformHits: string[] = [];
let sitePosts: string[] = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

beforeAll(async () => {
  platformServer = createServer((req, res) => {
    platformHits.push(`${req.method} ${req.url}`);
    res.writeHead(204);
    res.end();
  });
  platformPort = await listen(platformServer);
  siteServer = createServer((req, res) => {
    if (req.method !== 'GET') {
      sitePosts.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    const ga = `http://www.google-analytics.com:${platformPort}`;
    const linkedin = `http://px.ads.linkedin.com:${platformPort}`;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`
      <form id="pedido" method="post" action="/api/pedido"><input name="email"><button id="enviar">Enviar</button></form>
      <button id="comprar">Comprar</button>
      <button id="pedir">Pedir información</button>
      <script>
        // El envío a GA4 sale solo cuando el servidor del sitio contesta que sí.
        document.getElementById('pedir').addEventListener('click', () => {
          fetch('/api/informes', { method: 'POST', body: '{"plan":1}' })
            .then((response) => response.json())
            .then((body) => { if (body.success) navigator.sendBeacon('${ga}/g/collect?v=2&tid=G-TEST123&en=lead', ''); })
            .catch(() => {});
        });
        // Hit de GA4 al cargar (page_view) y uno de LinkedIn por imagen.
        navigator.sendBeacon('${ga}/g/collect?v=2&tid=G-TEST123&en=page_view', '');
        new Image().src = '${linkedin}/collect?pid=123';
        document.getElementById('comprar').addEventListener('click', () => {
          navigator.sendBeacon('${ga}/g/collect?v=2&tid=G-TEST123', 'en=purchase&ep.metodo=tarjeta');
          fetch('/api/carrito', { method: 'POST', body: '{"sku":1}' }).catch(() => {});
        });
      </script>`);
  });
  siteOrigin = `http://public.test:${await listen(siteServer)}`;
});

beforeEach(() => {
  platformHits = [];
  sitePosts = [];
  vi.stubEnv('QA_NAV_DELAY_MS', '0');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '300');
  vi.stubEnv('QA_TARGET_TIMEOUT_MS', '3000');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});

afterAll(async () => {
  await shared.close();
  for (const server of [siteServer, platformServer]) {
    server.closeAllConnections();
    server.close();
  }
});

describe('validación en vivo con un navegador real', () => {
  it('control: sin la guarda, los envíos sí llegan a la plataforma y al sitio', async () => {
    const context = await newGuardedContext(await launcher());
    const page = await context.newPage();
    await gotoPublicUrl(page, `${siteOrigin}/`);
    await page.click('#comprar');
    await expect.poll(() => platformHits, { timeout: 15_000 }).toEqual(['GET /collect?pid=123']);
    await expect.poll(() => sitePosts, { timeout: 15_000 }).toEqual(['POST /api/carrito']);
    await context.close();
  });

  it('verifica el hit de GA4 con su evento sin que llegue a la plataforma, ni el POST al sitio', async () => {
    const result = await runLiveCheck(
      {
        baseUrl: `${siteOrigin}/`,
        item: {
          itemId: 'live-1',
          interactions: [{ type: 'click', selector: '#comprar' }],
          expectedEvent: '',
          platformExpectations: [{ platform: 'ga4', event: 'purchase' }],
        },
      },
      launcher
    );

    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
    expect(result.tracking?.hits.some((hit) => hit.platform === 'ga4' && hit.event === 'purchase')).toBe(true);
    expect(result.liveTraffic?.blockedPlatformHits.length).toBeGreaterThanOrEqual(2);
    expect(result.liveTraffic?.blockedSiteRequests).toEqual([{ method: 'POST', url: `${siteOrigin}/api/carrito` }]);
    // Los abortos de la guarda no aparecen como problemas de la página.
    expect((result.failedRequests ?? []).some((entry) => /blocked/i.test(entry))).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(platformHits).toEqual([]);
    expect(sitePosts).toEqual([]);
  });

  it('con los envíos al sitio contestados en el navegador, lo que espera la respuesta se comprueba y nada sale', async () => {
    const item = {
      itemId: 'live-3',
      interactions: [{ type: 'click' as const, selector: '#pedir' }],
      expectedEvent: '',
      platformExpectations: [{ platform: 'ga4' as const, event: 'lead' }],
    };
    const blocked = await runLiveCheck({ baseUrl: `${siteOrigin}/`, item }, launcher);
    expect(blocked.passed).toBe(false);

    const answered = await runLiveCheck({ baseUrl: `${siteOrigin}/`, item, answerSiteWrites: true }, launcher);
    expect(answered.error).toBeUndefined();
    expect(answered.passed).toBe(true);
    expect(answered.liveTraffic?.blockedSiteRequests).toEqual([{ method: 'POST', url: `${siteOrigin}/api/informes` }]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sitePosts).toEqual([]);
    expect(platformHits).toEqual([]);
  });

  it('contestar los envíos no deja salir el formulario que cambia de página', async () => {
    const result = await runLiveCheck(
      {
        baseUrl: `${siteOrigin}/`,
        item: {
          itemId: 'live-4',
          interactions: [{ type: 'click', selector: '#enviar' }],
          expectedEvent: '',
          networkMatch: ['google-analytics.com'],
        },
        answerSiteWrites: true,
      },
      launcher
    );
    expect(result.liveTraffic?.blockedSiteRequests).toContainEqual({ method: 'POST', url: `${siteOrigin}/api/pedido` });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sitePosts).toEqual([]);
  });

  it('un formulario que se envía de verdad tampoco llega al sitio', async () => {
    const result = await runLiveCheck(
      {
        baseUrl: `${siteOrigin}/`,
        item: {
          itemId: 'live-2',
          interactions: [
            { type: 'fill', selector: 'input[name=email]', value: 'prueba@ejemplo.com' },
            { type: 'click', selector: '#enviar' },
          ],
          expectedEvent: '',
          networkMatch: ['google-analytics.com'],
        },
      },
      launcher
    );
    expect(result.passed).toBe(true);
    expect(result.liveTraffic?.blockedSiteRequests).toContainEqual({ method: 'POST', url: `${siteOrigin}/api/pedido` });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sitePosts).toEqual([]);
    expect(platformHits).toEqual([]);
  });
});
