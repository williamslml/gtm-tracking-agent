/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano servido por
// Cloudflare) y manipulan globals del navegador (window.tracker, dataLayer,
// trackerQueue) que no tienen tipos propios del lado del SDK.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type ConsoleMessage, type Page } from 'playwright';

/**
 * Bootstrap agnostico del SDK:
 *  - arranca al ejecutarse el script, aunque document.body todavia no exista
 *    (instalacion desde <head>, inyeccion async, cualquier medio);
 *  - cargarlo dos veces es un no-op (un solo tracker.ready y un solo evento
 *    por interaccion: el dedup es por instancia, asi que dos engines
 *    duplicarian los eventos del dataLayer);
 *  - lo que depende del DOM (MutationObserver y overlays de QA) se difiere
 *    hasta que exista document.body, sin morir en el try/catch.
 */

const SDK_PATH = fileURLToPath(new URL('../../../sdk/tracking-sdk.js', import.meta.url));
const QA_PATH = fileURLToPath(new URL('../../../sdk/tracker-qa.js', import.meta.url));
const PAGE_PATH = '/sdk-test';
const HTML = '<!doctype html><html><head></head><body><button id="go">Ir</button></body></html>';

async function servePage(page: Page) {
  await page.route(
    (url) => url.pathname === PAGE_PATH,
    (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML })
  );
}

function pageUrl(query = '') {
  return `http://127.0.0.1:51999${PAGE_PATH}${query}`;
}

describe('SDK - bootstrap agnostico de instalacion', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  }, 120_000);

  it('arranca sin document.body: registerEvent ya existe en DOMContentLoaded y el click delegado llega al dataLayer', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const logs: string[] = [];
    page.on('console', (message: ConsoleMessage) => {
      if (message.type() === 'log') logs.push(message.text());
    });
    await servePage(page);

    await page.addInitScript(() => {
      (window as any).__bodyWasNullAtInit = document.body === null;
      (window as any).__registerEventAtDomReady = 'el-probe-no-corrio';
      document.addEventListener('DOMContentLoaded', () => {
        (window as any).__registerEventAtDomReady = typeof (window as any).tracker?.registerEvent;
      });

      let engineFlag: unknown;
      Object.defineProperty(window, '__trackingSdkEngine', {
        configurable: true,
        get: () => engineFlag,
        set: (value: unknown) => {
          engineFlag = value;
          if (value) {
            (window as any).__engineStartedAt = {
              readyState: document.readyState,
              bodyNull: document.body === null,
            };
          }
        },
      });
    });
    await page.addInitScript({ path: SDK_PATH });

    await page.goto(pageUrl());

    const boot = await page.evaluate(() => ({
      bodyWasNullAtInit: (window as any).__bodyWasNullAtInit,
      registerEventAtDomReady: (window as any).__registerEventAtDomReady,
      engineStartedAt: (window as any).__engineStartedAt,
      version: (window as any).__trackingSdkVersion,
      registerEvent: typeof (window as any).tracker.registerEvent,
    }));

    expect(boot.bodyWasNullAtInit).toBe(true);
    expect(boot.registerEventAtDomReady).toBe('function');
    expect(boot.engineStartedAt).toEqual({ readyState: 'loading', bodyNull: true });
    expect(boot.version).toBe('1.3.0');
    expect(boot.registerEvent).toBe('function');

    const activado = logs.filter((line) => line.includes('[tracking-sdk] activado'));
    expect(activado).toHaveLength(1);
    expect(activado[0]).toContain('readyState=loading');
    expect(activado[0]).toContain('body=no');

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'click_hero',
        name: 'Click Hero',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
    });
    await page.click('#go');

    const eventNames = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').map((entry: any) => entry.event_name)
    );

    expect(eventNames).toEqual(['click_hero']);
    await context.close();
  }, 120_000);

  it('cargarlo dos veces es un no-op: un solo tracker.ready, un solo evento y aviso por consola', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const warnings: string[] = [];
    const logs: string[] = [];
    page.on('console', (message: ConsoleMessage) => {
      if (message.type() === 'warning') warnings.push(message.text());
      if (message.type() === 'log') logs.push(message.text());
    });

    await servePage(page);
    await page.goto(pageUrl());

    await page.addScriptTag({ path: SDK_PATH });
    await page.addScriptTag({ path: SDK_PATH });

    const boot = await page.evaluate(() => ({
      ready: (window as any).dataLayer.filter((entry: any) => entry.event === 'tracker.ready').length,
      version: (window as any).__trackingSdkVersion,
    }));

    expect(boot.ready).toBe(1);
    expect(boot.version).toBe('1.3.0');

    const duplicada = warnings.filter((warning) => warning.includes('carga duplicada'));
    expect(duplicada).toHaveLength(1);
    expect(logs.filter((line) => line.includes('[tracking-sdk] activado'))).toHaveLength(1);
    expect(logs.filter((line) => line.includes('[tracking-sdk]'))).toHaveLength(1);

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'click_go',
        name: 'Click Go',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
    });
    await page.click('#go');

    const eventNames = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').map((entry: any) => entry.event_name)
    );

    expect(eventNames).toEqual(['click_go']);
    await context.close();
  }, 120_000);

  it('con ?tracker_qa= y el SDK inyectado sin URL propia, no pide ningún módulo: no hay dirección central de respaldo', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);

    const modulosPedidos: string[] = [];
    await page.route(
      (url) => url.pathname.endsWith('/tracker-qa.js'),
      async (route) => {
        modulosPedidos.push(route.request().url());
        await route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: '' });
      }
    );

    const encoded = Buffer.from(JSON.stringify({ expectedEvent: 'Click Hero' }), 'utf8').toString('base64url');
    await page.addInitScript({ path: SDK_PATH });
    await page.goto(pageUrl(`?tracker_qa=${encoded}`));
    await new Promise((resolve) => setTimeout(resolve, 300));

    const loaded = await page.evaluate(() => ({
      core: (window as any).__trackingSdkVersion,
      module: (window as any).__trackingSdkQaVersion,
    }));
    expect(loaded.core).toBeTruthy();
    expect(loaded.module).toBeUndefined();
    expect(modulosPedidos).toEqual([]);
    await context.close();
  }, 120_000);

  it('con ?tracker_qa= y el SDK cargado desde el Worker de un espacio, el core pide tracker-qa.js al mismo origen y el overlay aparece', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);

    const SPACE = 'https://gtm-agent-demo-1a2b3c4d.cuenta.workers.dev';
    const modulosPedidos: string[] = [];
    await page.route(
      (url) => url.hostname.endsWith('.workers.dev'),
      async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/sdk/v1/tracker-qa.js') modulosPedidos.push(route.request().url());
        const file = pathname === '/sdk/v1/tracker-qa.js' ? QA_PATH : SDK_PATH;
        await route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: readFileSync(file, 'utf8') });
      }
    );

    const encoded = Buffer.from(JSON.stringify({ expectedEvent: 'Click Hero' }), 'utf8').toString('base64url');
    await page.goto(pageUrl(`?tracker_qa=${encoded}`));
    await page.addScriptTag({ url: `${SPACE}/sdk/v1/tracking-sdk.js` });
    await page.waitForFunction(() => !!(window as any).__trackingSdkQaVersion, null, { timeout: 10_000 });

    // Este test cubre el CONTRATO del core (pide el módulo solo con el parámetro y desde el origen del propio
    // SDK). Que el panel aparezca con un link firmado y verificado se prueba en `sdk.qa-pick-security.test.ts`.
    expect(modulosPedidos).toEqual([`${SPACE}/sdk/v1/tracker-qa.js`]);
    await context.close();
  }, 120_000);

  it('sin los parametros de QA, el core no descarga tracker-qa.js', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);

    let pedidos = 0;
    await page.route(
      (url) => url.pathname.endsWith('/tracker-qa.js'),
      (route) => {
        pedidos++;
        return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: '' });
      }
    );

    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });
    await page.click('#go').catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(pedidos).toBe(0);
    await context.close();
  }, 120_000);

  it('procesa la cola del snippet de <head>: llamar a window.tracker.* antes de que el SDK cargue no pierde nada', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const logs: string[] = [];
    const errors: string[] = [];
    page.on('console', (message: ConsoleMessage) => {
      if (message.type() === 'log') logs.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(String(error)));
    await servePage(page);

    await page.addInitScript(() => {
      const w = window as any;
      w.trackerQueue = w.trackerQueue || [];
      w.tracker = w.tracker || {
        registerEvent: (cfg: unknown) => w.trackerQueue.push(['register', cfg]),
        track: (name: string, data: unknown) => w.trackerQueue.push(['track', name, data]),
        ecommerce: (name: string, data: unknown, eco: unknown) =>
          w.trackerQueue.push(['ecommerce', name, data, eco]),
      };

      w.__stubWasInPlace = typeof w.tracker.registerEvent === 'function';
      w.tracker.registerEvent({
        id: 'click_go_queued',
        name: 'Click De La Cola',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
      w.tracker.track('Vista inicial', { seccion: 'hero' });
      w.tracker.ecommerce('Compra', { valor: 10 }, { transaccion: 'T1' });
      w.__queuedAtBoot = w.trackerQueue.length;
    });
    await page.addInitScript({ path: SDK_PATH });

    await page.goto(pageUrl());

    const after = await page.evaluate(() => {
      const w = window as any;
      return {
        stubWasInPlace: w.__stubWasInPlace,
        queuedAtBoot: w.__queuedAtBoot,
        // Despues del arranque la cola ya no es un array: queda un shim con
        // `push` que aplica lo que llegue al engine (asi una referencia vieja
        // al provisorio no pierde llamadas posteriores al arranque).
        queueAfterBootIsShim: typeof w.trackerQueue.push === 'function' && w.trackerQueue.length === undefined,
        realRegisterEvent: typeof w.tracker.registerEvent,
        eventNames: w.dataLayer
          .filter((entry: any) => entry.event === 'custom.track' || entry.event === 'ecommerce.track')
          .map((entry: any) => entry.event + ':' + entry.event_name),
      };
    });

    expect(after.stubWasInPlace).toBe(true);
    expect(after.queuedAtBoot).toBe(3);
    expect(after.queueAfterBootIsShim).toBe(true);
    expect(after.realRegisterEvent).toBe('function');
    expect(after.eventNames).toEqual(['custom.track:vista_inicial', 'ecommerce.track:compra']);

    await page.click('#go');
    const eventNames = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').map((entry: any) => entry.event_name)
    );
    expect(eventNames).toEqual(['vista_inicial', 'click_de_la_cola']);

    // Después del arranque, el global sigue exponiendo la API pública completa
    // (no solo registerEvent): track/ecommerce se reexponen sobre el engine.
    const postBoot = await page.evaluate(() => {
      const w = window as any;
      const api = {
        registerEvent: typeof w.tracker.registerEvent,
        track: typeof w.tracker.track,
        ecommerce: typeof w.tracker.ecommerce,
      };
      w.tracker.track('Post Arranque', { seccion: 'footer' });
      return api;
    });
    expect(postBoot).toEqual({ registerEvent: 'function', track: 'function', ecommerce: 'function' });

    const postBootNames = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').map((entry: any) => entry.event_name)
    );
    expect(postBootNames).toEqual(['vista_inicial', 'click_de_la_cola', 'post_arranque']);

    expect(logs.filter((line) => line.includes('[tracking-sdk] activado'))).toHaveLength(1);
    expect(errors).toEqual([]);
    await context.close();
  }, 120_000);
});
