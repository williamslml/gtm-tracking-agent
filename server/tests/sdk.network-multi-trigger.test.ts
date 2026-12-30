/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano) y manipulan globals del navegador (window.tracker, dataLayer)
// que no tienen tipos propios del lado del SDK.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { type Browser } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

/**
 * Los eventos multi-trigger de red (OR/AND/Sequence) deben resolver con el
 * interceptor unico del SDK, no apilando un wrapper de `fetch`/XHR por evento.
 *
 * Defecto real corregido: `_setupNetworkMultiTrigger` parcheaba `fetch`/XHR
 * una vez por trigger de red (K eventos = K capas anidadas, permanentes), y su
 * `if` solo cubria `http-request`/`fetch`, asi que un multi-trigger de tipo
 * `xhr` no instalaba nada y nunca disparaba.
 */

const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const PING_URL = 'http://127.0.0.1:51999/api/ping';

describe('SDK - interceptor unico para multi-trigger de red', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);

  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  it('intercepta la red una sola vez, recién con el primer evento que la usa, y dispara los multi-trigger de tipo xhr', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.route(/\/api\/p[io]ng$/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: '{"ok":true}',
      })
    );

    await page.setContent('<html><body><button id="go">Ir</button></body></html>');
    await page.addScriptTag({ path: SDK_PATH });

    const patching = await page.evaluate(() => {
      const tracker = (window as any).tracker;
      const native = window.fetch;
      tracker.registerEvent({
        id: 'clic',
        name: 'Clic',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
      const sinUso = window.fetch === native;
      tracker.registerEvent({
        id: 'otro_http',
        name: 'Otro',
        eventType: 'custom',
        trigger: 'http-request',
        xhrConfig: { endpoint: '/api/nada' },
        parameters: [],
      });
      const conUso = window.fetch !== native;
      const before = {
        fetch: window.fetch,
        open: XMLHttpRequest.prototype.open,
        send: XMLHttpRequest.prototype.send,
      };

      tracker.registerEvent({
        id: 'multi_http',
        name: 'Multi Http',
        eventType: 'custom',
        multiTriggerMode: 'or',
        triggers: [
          { trigger: 'http-request', xhrConfig: { endpoint: '/api/ping' } },
          { trigger: 'http-request', xhrConfig: { endpoint: '/api/otro' } },
        ],
        parameters: [],
      });
      tracker.registerEvent({
        id: 'multi_xhr',
        name: 'Multi Xhr',
        eventType: 'custom',
        multiTriggerMode: 'or',
        triggers: [{ trigger: 'xhr', xhrConfig: { endpoint: '/api/ping' } }],
        parameters: [],
      });
      // Otra dirección: un `or` ya cumplido no vuelve a salir, así que el XHR necesita el suyo.
      tracker.registerEvent({
        id: 'solo_xhr',
        name: 'Solo Xhr',
        eventType: 'custom',
        multiTriggerMode: 'or',
        triggers: [{ trigger: 'xhr', xhrConfig: { endpoint: '/api/pong' } }],
        parameters: [],
      });
      tracker.registerEvent({
        id: 'single_http',
        name: 'Single Http',
        eventType: 'custom',
        trigger: 'http-request',
        xhrConfig: { endpoint: '/api/ping' },
        parameters: [],
      });

      return {
        sinUso,
        conUso,
        fetchIntacto: window.fetch === before.fetch,
        openIntacto: XMLHttpRequest.prototype.open === before.open,
        sendIntacto: XMLHttpRequest.prototype.send === before.send,
      };
    });

    expect(patching).toEqual({ sinUso: true, conUso: true, fetchIntacto: true, openIntacto: true, sendIntacto: true });

    const afterFetch = await page.evaluate(async (url) => {
      await fetch(url);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const tracker = (window as any).tracker;
      return {
        history: tracker._networkHistory.length,
        eventNames: (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_name)
          .sort(),
      };
    }, PING_URL);

    expect(afterFetch.history).toBe(1);
    expect(afterFetch.eventNames).toEqual(['multi_http', 'multi_xhr', 'single_http']);

    const afterXhr = await page.evaluate(async (url) => {
      await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url.replace('ping', 'pong'));
        xhr.addEventListener('load', () => resolve(null));
        xhr.addEventListener('error', () => resolve(null));
        xhr.send();
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const tracker = (window as any).tracker;
      return {
        history: tracker._networkHistory.length,
        eventNames: (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_name),
      };
    }, PING_URL);

    expect(afterXhr.history).toBe(2);
    expect(afterXhr.eventNames).toContain('solo_xhr');

    await context.close();
  }, 120_000);
});
