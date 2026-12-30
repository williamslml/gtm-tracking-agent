/**
 * Ninguna prueba manda tráfico real a las plataformas, por ningún camino que abra el
 * navegador. La página envía por todos los mecanismos que usan los tags y un
 * servidor local hace de plataforma: no debe recibir ni un envío.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const PLATFORMS = [
  'www.google-analytics.com',
  'googleads.g.doubleclick.net',
  '1234567.fls.doubleclick.net',
  'www.facebook.com',
  'analytics.tiktok.com',
  'px.ads.linkedin.com',
  'analytics.twitter.com',
  'bat.bing.com',
  'e.clarity.ms',
];
const HOSTS = vi.hoisted(() => new Set<string>());

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { scanGtmContainers } from '../src/browser/container-scan.js';
import {
  closeAllQaSessions,
  findElement,
  runEventConfigPreview,
  runLiveCheck,
  runPairedQaSuite,
  runQaSuite,
} from '../src/browser/runner.js';
import { checkSdkInBrowser } from '../src/browser/sdk-check.js';
import type { BrowserLauncher } from '../src/browser/sessions.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
let platform: LocalServer;
let baseUrl: string;
let received: string[] = [];
let siteWrites: string[] = [];
/** Hosts a los que la página intentó enviar y la guarda cortó. */
let blockedHosts = new Set<string>();

const launcher: BrowserLauncher = async () => {
  const browser = await shared.launcher();
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    context.on('requestfailed', (request) => {
      const { hostname } = new URL(request.url());
      if (hostname !== 'public.test' && request.failure()?.errorText.includes('BLOCKED_BY_CLIENT'))
        blockedHosts.add(hostname);
    });
    return context;
  };
  return browser;
};

function pageHtml(port: number): string {
  const url = (host: string, path: string) => `http://${host}:${port}${path}`;
  return `<!doctype html><html><body>
    <button id="cta">Quiero una demo</button>
    <button id="ir">Salir del sitio</button>
    <iframe name="oculto" hidden></iframe>
    <iframe hidden src="${url('1234567.fls.doubleclick.net', '/activityi;src=1234567;type=a;cat=b;ord=1')}"></iframe>
    <form id="meta" method="post" target="oculto" action="${url('www.facebook.com', '/tr/')}"><input name="ev" value="PageView"></form>
    <script async src="http://www.googletagmanager.com:${port}/gtm.js?id=GTM-PRUEBA1"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001&en=page_view')}', '');
      new Image().src = '${url('px.ads.linkedin.com', '/collect?pid=12345')}';
      new Image().src = '${url('bat.bing.com', '/action/0?ti=1234567&evt=pageLoad')}';
      fetch('${url('analytics.tiktok.com', '/api/v2/pixel')}', { method: 'POST', body: '{}', mode: 'no-cors', keepalive: true }).catch(() => {});
      for (const src of ['${url('googleads.g.doubleclick.net', '/pagead/viewthroughconversion/123456789/?random=1&fmt=4')}', '${url('analytics.twitter.com', '/i/adsct?type=javascript&txn_id=abcde')}']) {
        const script = document.createElement('script');
        script.src = src;
        document.head.append(script);
      }
      // El worker tarda en arrancar: avisa cuando ya intentó su envío, para que una prueba pueda esperarlo.
      new Worker(URL.createObjectURL(new Blob(["fetch('${url('e.clarity.ms', '/collect')}', { method: 'POST', body: 'x', mode: 'no-cors' }).catch(() => {}).then(() => postMessage('listo'))"]))).onmessage = () => {
        document.body.insertAdjacentHTML('beforeend', '<button id="worker-listo">Listo</button>');
      };
      document.getElementById('meta').submit();
      fetch('/api/al-cargar', { method: 'POST', body: '{}' }).catch(() => {});
      document.getElementById('cta').addEventListener('click', () => {
        window.dataLayer.push({ event: 'clic_cta' });
        navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001')}', 'en=clic_cta');
      });
      document.getElementById('ir').addEventListener('click', () => {
        window.dataLayer.push({ event: 'salida' });
        navigator.sendBeacon('${url('www.google-analytics.com', '/g/collect?v=2&tid=G-PRUEBA0001')}', 'en=salida');
        location.href = '/gracias';
      });
    </script></body></html>`;
}

beforeAll(async () => {
  for (const host of [...PLATFORMS, 'www.googletagmanager.com', 'public.test']) HOSTS.add(host);
  platform = await localServer((request, response) => {
    if (request.url?.startsWith('/gtm.js')) {
      response.writeHead(200, { 'content-type': 'application/javascript' });
      response.end("window.google_tag_manager = { 'GTM-PRUEBA1': {} };");
      return;
    }
    received.push(`${request.method} ${request.headers.host}${request.url}`);
    response.writeHead(204).end();
  });
  site = await localServer((request, response) => {
    if (request.method !== 'GET') {
      siteWrites.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    if (request.url === '/sdk/tracking-sdk.min.js') {
      // Una versión publicada anterior: ocupa el lugar del SDK y no conoce los pasos.
      response
        .writeHead(200, { 'content-type': 'application/javascript' })
        .end(
          'window.__trackingSdkDispatcher = true; window.__trackingSdkEngine = true; window.tracker = { registerEvent: function () {} };'
        );
      return;
    }
    if (request.url === '/sdk-viejo') {
      response
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<script src="/sdk/tracking-sdk.min.js"></script><a href="#">Ir</a>');
      return;
    }
    if (request.url === '/multipagina' || request.url === '/csp') {
      const csp = request.url === '/csp' ? { 'content-security-policy': "default-src 'self'; script-src 'self'" } : {};
      response
        .writeHead(200, { 'content-type': 'text/html', ...csp })
        .end(
          '<a href="/gracias">Ir</a><form action="/gracias"><button>Enviar</button></form><input><select><option>A</option><option value="b">Plan B</option></select>'
        );
      return;
    }
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(request.url === '/gracias' ? '<p>Gracias</p>' : pageHtml(platform.port));
  });
  baseUrl = `http://public.test:${site.port}/`;
});

beforeEach(() => {
  received = [];
  siteWrites = [];
  blockedHosts = new Set();
  vi.stubEnv('QA_NAV_DELAY_MS', '300');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '300');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});

afterAll(async () => {
  await shared.close();
  site.close();
  platform.close();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 1_000));
const click = [{ type: 'click' as const, selector: '#cta' }];
const environment = { authorizationCode: 'auth-prueba', environmentId: '1' };

async function expectNothingSent(): Promise<void> {
  await expect.poll(() => [...blockedHosts].sort(), { timeout: 10_000 }).toEqual([...PLATFORMS].sort());
  // También al cerrar la página, cuando salen los envíos con keepalive.
  await closeAllQaSessions();
  await settle();
  expect(received).toEqual([]);
}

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
  });

  it('un QA que falla no culpa a la página por los cortes de la guarda', async () => {
    vi.stubEnv('QA_TARGET_TIMEOUT_MS', '1000');
    const [result] = await runQaSuite(
      { baseUrl, ...environment, items: [{ itemId: 'a', expectedEvent: 'no_existe', interactions: [] }] },
      launcher
    );
    expect(result!.passed).toBe(false);
    expect(result!.error).not.toMatch(/BLOCKED_BY_CLIENT|request a la plataforma falló|se cortaron/);
    expect([...result!.pageErrors!, ...result!.failedRequests!].join()).not.toContain('BLOCKED_BY_CLIENT');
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
    await expectNothingSent();
    expect(siteWrites).toContain('POST /api/al-cargar');
  });

  it('prueba previa de un evento, antes de crear nada en GTM', async () => {
    const eventConfig = {
      id: 'evt-1',
      name: 'Clic Demo',
      eventType: 'custom',
      trigger: 'click',
      selector: '#cta',
      parameters: [],
    };
    const result = await runEventConfigPreview(
      { baseUrl, eventConfig, interactions: click, expectedEvent: 'Clic Demo' },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
    await expectNothingSent();
    expect(siteWrites).toContain('POST /api/al-cargar');
  });

  it('prueba previa de un evento con pasos: el flujo completo, y su vencimiento adelantando el reloj', async () => {
    const flow = {
      id: 'flujo',
      name: 'Flujo Completo',
      eventType: 'custom',
      steps: [
        { trigger: 'click', selector: '#cta', remember: [{ as: 'ruta', source: 'pagePath' }] },
        { trigger: 'click', selector: '#cta' },
      ],
      parameters: [{ key: 'path', source: 'remembered', value: 'ruta' }],
    };
    const done = await runEventConfigPreview(
      {
        baseUrl,
        eventConfig: flow,
        interactions: [...click, { type: 'wait', ms: 1000 }, ...click],
        expectedEvent: 'Flujo Completo',
      },
      launcher
    );
    expect(done.error).toBeUndefined();
    expect(done.observedDataLayer).toContainEqual(
      expect.objectContaining({ event_name: 'flujo_completo', event_data: { path: new URL(baseUrl).pathname } })
    );

    const abandoned = {
      ...flow,
      id: 'abandono',
      steps: [flow.steps[0]!, { trigger: 'click', selector: '#nunca' }],
      within: 60000,
      otherwise: { name: 'Flujo Abandonado' },
    };
    const expired = await runEventConfigPreview(
      {
        baseUrl,
        eventConfig: abandoned,
        interactions: [...click, { type: 'advance', ms: 60001 }],
        expectedEvent: 'Flujo Abandonado',
      },
      launcher
    );
    expect(expired.error).toBeUndefined();
    expect(expired.observedDataLayer).toContainEqual(expect.objectContaining({ event_name: 'flujo_abandonado' }));

    // Sin adelantar el reloj no sale nada, y la prueba dice hasta dónde llegó el flujo.
    const waiting = await runEventConfigPreview(
      { baseUrl, eventConfig: abandoned, interactions: click, expectedEvent: 'Flujo Abandonado' },
      launcher
    );
    expect(waiting.passed).toBe(false);
    expect(waiting.sdkTrace).toContainEqual({ id: 'abandono', reason: 'step', detail: 0 });
  });

  it('la prueba previa usa el SDK del plugin aunque el sitio ya cargue otra versión', async () => {
    const flow = {
      id: 'flujo',
      name: 'Con Pasos',
      eventType: 'custom',
      steps: [{ trigger: 'click', selector: 'a' }],
      parameters: [],
    };
    const result = await runEventConfigPreview(
      {
        baseUrl: new URL('/sdk-viejo', baseUrl).href,
        eventConfig: flow,
        interactions: [{ type: 'click', selector: 'a' }],
        expectedEvent: 'Con Pasos',
      },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.passed).toBe(true);
  });

  it.each([
    [
      'un enlace que cambia de página',
      '/multipagina',
      { trigger: 'click', selector: 'a' },
      [{ type: 'click' as const, selector: 'a' }],
    ],
    [
      'un formulario que cambia de página',
      '/multipagina',
      { trigger: 'form-submit', selector: 'form' },
      [{ type: 'click' as const, selector: 'button' }],
    ],
    [
      'una lista desplegable',
      '/multipagina',
      { trigger: 'change', selector: 'select' },
      [{ type: 'fill' as const, selector: 'select', value: 'Plan B' }],
    ],
    [
      'un campo de texto',
      '/multipagina',
      { trigger: 'change', selector: 'input' },
      [{ type: 'fill' as const, selector: 'input', value: 'hola' }],
    ],
    [
      'un sitio con política de contenido estricta',
      '/csp',
      { trigger: 'click', selector: 'a' },
      [{ type: 'click' as const, selector: 'a' }],
    ],
  ])('prueba previa en %s', async (_name, path, trigger, interactions) => {
    const eventConfig = {
      id: 'evt-1',
      name: 'accion',
      eventType: 'custom',
      parameters: [{ key: 'path', source: 'pagePath' }],
      ...trigger,
    };
    const result = await runEventConfigPreview(
      { baseUrl: new URL(path, baseUrl).href, eventConfig, interactions, expectedEvent: 'accion' },
      launcher
    );
    expect(result.error).toBeUndefined();
    expect(result.observedDataLayer).toContainEqual(
      expect.objectContaining({ event_name: 'accion', event_data: { path } })
    );
  });

  it('revisión de un evento publicado: tampoco envía nada al sitio', async () => {
    const result = await runLiveCheck(
      { baseUrl, item: { itemId: 'a', expectedEvent: 'clic_cta', interactions: click } },
      launcher
    );
    expect(result.passed).toBe(true);
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('búsqueda de un elemento', async () => {
    const result = await findElement(baseUrl, 'Quiero una demo', 'single', launcher);
    expect(result.exactMatch?.visibleText).toBe('Quiero una demo');
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('detección de contenedores', async () => {
    const [page] = await scanGtmContainers([baseUrl], { launchBrowser: launcher });
    expect(page).toMatchObject({ path: '/', containerIds: ['GTM-PRUEBA1'] });
    expect(page!.error).toBeUndefined();
    expect(page!.platforms).toContainEqual({ platform: 'ga4', id: 'G-PRUEBA0001' });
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
    await expectNothingSent();
    expect(siteWrites).toEqual([]);
  });

  it('cada camino cierra el navegador que abrió', () => {
    expect(shared.openLaunches()).toBe(0);
  });
});
