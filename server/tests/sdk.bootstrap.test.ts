/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano) y manipulan globals del navegador (window.tracker, dataLayer,
// trackerQueue) que no tienen tipos propios del lado del SDK.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Browser, type ConsoleMessage, type Page } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

/**
 * Bootstrap agnostico del SDK:
 *  - arranca al ejecutarse el script, aunque document.body todavia no exista
 *    (instalacion desde <head>, inyeccion async, cualquier medio);
 *  - cargarlo dos veces es un no-op (un solo tracker.ready y un solo evento
 *    por interaccion: el dedup es por instancia, asi que dos engines
 *    duplicarian los eventos del dataLayer);
 *  - lo que depende del DOM (MutationObserver) se difiere
 *    hasta que exista document.body, sin morir en el try/catch.
 */

const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const SDK_VERSION = /__trackingSdkVersion = '([^']+)'/.exec(readFileSync(SDK_PATH, 'utf8'))![1];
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
    browser = await defaultLauncher();
  }, 120_000);

  afterAll(async () => {
    if (browser) await closeBrowser(browser);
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
    expect(boot.version).toBe(SDK_VERSION);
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
      (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name)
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
    expect(boot.version).toBe(SDK_VERSION);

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
      (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name)
    );

    expect(eventNames).toEqual(['click_go']);
    await context.close();
  }, 120_000);

  it('ignora ?tracker_qa= y ?tracker_pick= aunque cargue desde su propia URL: el SDK no pide ningún otro archivo', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);

    const cdn = 'https://cdn.jsdelivr.net/npm/@prueba/sdk@2.0.0';
    const pedidos: string[] = [];
    await page.route(
      (url) => url.pathname !== PAGE_PATH,
      async (route) => {
        pedidos.push(route.request().url());
        await route.fulfill({
          contentType: 'application/javascript; charset=utf-8',
          body: readFileSync(SDK_PATH, 'utf8'),
        });
      }
    );

    const encoded = Buffer.from(JSON.stringify({ expectedEvent: 'Click Hero' }), 'utf8').toString('base64url');
    await page.goto(pageUrl(`?tracker_qa=${encoded}&tracker_pick=${encoded}`));
    await page.addScriptTag({ url: `${cdn}/tracking-sdk.js` });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(await page.evaluate(() => (window as any).__trackingSdkVersion)).toBe(SDK_VERSION);
    expect(pedidos.filter((url) => !url.endsWith('/favicon.ico'))).toEqual([`${cdn}/tracking-sdk.js`]);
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
        ecommerce: (name: string, data: unknown, eco: unknown) => w.trackerQueue.push(['ecommerce', name, data, eco]),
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
      (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name)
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
      (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name)
    );
    expect(postBootNames).toEqual(['vista_inicial', 'click_de_la_cola', 'post_arranque']);

    expect(logs.filter((line) => line.includes('[tracking-sdk] activado'))).toHaveLength(1);
    expect(errors).toEqual([]);
    await context.close();
  }, 120_000);
});
