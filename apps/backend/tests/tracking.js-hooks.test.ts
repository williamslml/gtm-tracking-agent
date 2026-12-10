/**
 * Motor de hooks de JS (`tracking/js-hooks.ts`): la segunda fuente de evidencia
 * del QA. Los casos usan las convenciones de argumentos de cada SDK, con los
 * formatos reales que se ven en producción (referencia de Meta aportada por el
 * usuario el 2026-09-19 y convenciones de `uetq`/`ttq`/`twq`/`lintrk`/`gtag`).
 */
import { describe, expect, it } from 'vitest';
import { analyzeJsCalls, installQaJsHooks, type QaJsCall } from '../src/tracking/js-hooks.js';
import { analyzeTrackingRequests } from '../src/tracking/registry.js';

const llamada = (target: string, args: unknown[], method = 'call'): QaJsCall => ({
  target,
  method,
  args,
  ts: 1,
  pageUrl: 'https://sitio.test/checkout',
});

describe('hooks de JS', () => {
  it('el instalador es autocontenido: se evalúa sin el módulo (regresión real)', () => {
    // Playwright serializa `installQaJsHooks.toString()` y lo ejecuta en la página,
    // donde NO existen las constantes del módulo. Referenciar una (`MAX_LLAMADAS`)
    // hacía que cada captura tirara `ReferenceError` dentro de la llamada del SDK:
    // se veía como "0 llamadas capturadas" y rompía el tag. Este eval reproduce
    // ese escenario (sin `sessionStorage` ni el módulo) y no debe explotar.
    const fuente = `(${installQaJsHooks.toString()})()`;
    const global = globalThis as unknown as Record<string, unknown>;
    delete global['__qaHooksInstalled'];
    delete global['__qaHooks'];
    expect(() => eval(fuente)).not.toThrow();
    expect(global['__qaHooksInstalled']).toBe(true);
    delete global['__qaHooksInstalled'];
    delete global['__qaHooks'];
  });

  it('Meta: `init` deja el pixel y los `track` sacan el evento con sus parámetros', () => {
    const hits = analyzeJsCalls([
      llamada('fbq', ['init', '513568524516621']),
      llamada('fbq', ['track', 'ViewContent', { content_type: 'product', value: 10 }]),
      llamada('fbq', ['trackCustom', 'RegistroExitoso']),
    ]);
    expect(hits.map((h) => [h.platform, h.accountId, h.event])).toEqual([
      ['meta', '513568524516621', null],
      ['meta', '513568524516621', 'ViewContent'],
      ['meta', '513568524516621', 'RegistroExitoso'],
    ]);
    expect(hits[1]!.params).toMatchObject({ content_type: 'product', value: '10' });
    expect(hits.every((h) => h.mechanism === 'js' && h.confidence >= 0.8)).toBe(true);
  });

  it('Meta: `trackSingle` toma el pixel de `args[1]` y el evento de `args[2]`', () => {
    const hits = analyzeJsCalls([llamada('fbq', ['trackSingle', '999999999', 'Purchase', { value: 5, currency: 'PEN' }])]);
    expect(hits[0]).toMatchObject({ platform: 'meta', accountId: '999999999', event: 'Purchase' });
    expect(hits[0]!.params).toMatchObject({ currency: 'PEN' });
  });

  it('TikTok: `ttq.track` normaliza `Purchase` a `CompletePayment` y guarda el pixel de `ttq.load`', () => {
    const hits = analyzeJsCalls([
      llamada('ttq', ['M6WTW49P9G935UMKXGJ2'], 'load'),
      llamada('ttq', ['Purchase', { value: 20, currency: 'USD' }], 'track'),
      llamada('ttq', [], 'page'),
    ]);
    expect(hits.map((h) => [h.platform, h.accountId, h.event])).toEqual([
      ['tiktok', 'M6WTW49P9G935UMKXGJ2', null],
      ['tiktok', 'M6WTW49P9G935UMKXGJ2', 'CompletePayment'],
      ['tiktok', 'M6WTW49P9G935UMKXGJ2', 'Pageview'],
    ]);
  });

  it('TikTok: el stub como FUNCIÓN (`ttq("track", …)`) también se lee bien (regresión real)', () => {
    // El pixel real es una función con cola: el comando va primero, así que el
    // nombre del evento está en `args[1]`. Sin esto, la conversión se registraba
    // como "track" y el pixel como "load" (bug real, 2026-09-19).
    const hits = analyzeJsCalls([
      llamada('ttq', ['load', 'M6WTW49P9G935UMKXGJ2']),
      llamada('ttq', ['track', 'CompletePayment', { value: 5, currency: 'PEN' }]),
    ]);
    expect(hits.map((h) => [h.accountId, h.event])).toEqual([
      ['M6WTW49P9G935UMKXGJ2', null],
      ['M6WTW49P9G935UMKXGJ2', 'CompletePayment'],
    ]);
    expect(hits[1]!.params).toMatchObject({ currency: 'PEN' });
  });

  it('Bing/UET: lee la cola (`config`, `event`) y el objeto `{ event, ti }`', () => {
    const hits = analyzeJsCalls([
      llamada('uetq', ['config', '596979903'], 'push'),
      llamada('uetq', ['event', 'RegistroExitoso', { gv: 1 }], 'push'),
      llamada('uetq', [['event', 'OtraCosa', { event: 'OtraCosa', ti: '201825357' }]], 'push'),
    ]);
    expect(hits.map((h) => [h.platform, h.accountId, h.event])).toEqual([
      ['bing_uet', '596979903', null],
      ['bing_uet', '596979903', 'RegistroExitoso'],
      ['bing_uet', '201825357', 'OtraCosa'],
    ]);
  });

  it('Bing/UET: ignora el `pageHide` (no es un evento del tag)', () => {
    const hits = analyzeJsCalls([llamada('uetq', [{ evt: 'pageHide', ti: '596979903' }], 'push')]);
    expect(hits).toEqual([]);
  });

  it('LinkedIn: `lintrk("track", { conversion_id })`', () => {
    const hits = analyzeJsCalls([llamada('lintrk', ['track', { conversion_id: '1040019177', pid: '5130040' }])]);
    expect(hits[0]).toMatchObject({ platform: 'linkedin', accountId: '5130040', event: 'track' });
    expect(hits[0]!.params).toMatchObject({ conversion_id: '1040019177' });
  });

  it('X/Twitter Ads: `twq("init")` + `twq("track", …)`', () => {
    const hits = analyzeJsCalls([
      llamada('twq', ['init', 'abc123']),
      llamada('twq', ['track', 'TwConversion', { conversion_id: 'conv-1', value: 3 }]),
    ]);
    expect(hits.map((h) => [h.platform, h.accountId, h.event])).toEqual([
      ['x_ads', 'abc123', null],
      ['x_ads', 'abc123', 'TwConversion'],
    ]);
  });

  it('Clarity: `clarity("event", nombre)`', () => {
    const hits = analyzeJsCalls([llamada('clarity', ['event', 'agrego_al_carrito', { precio: 9 }])]);
    expect(hits[0]).toMatchObject({ platform: 'clarity', event: 'agrego_al_carrito' });
  });

  it('GTag: `config`/`event` van a GA4 salvo que el destino sea `AW-…` (Google Ads)', () => {
    const hits = analyzeJsCalls([
      llamada('gtag', ['config', 'G-PRUEBA0001']),
      llamada('gtag', ['event', 'button_click', { section: 'home' }]),
      llamada('gtag', ['event', 'conversion', { send_to: 'AW-2390877285', value: 1 }]),
    ]);
    expect(hits.map((h) => [h.platform, h.accountId, h.event])).toEqual([
      ['ga4', 'G-PRUEBA0001', null],
      ['ga4', 'G-PRUEBA0001', 'button_click'],
      ['google_ads', 'AW-2390877285', 'conversion'],
    ]);
  });

  it('no duplica un evento que la red ya reportó (la red gana)', () => {
    const analysis = analyzeTrackingRequests(
      [{ url: 'https://www.facebook.com/tr?id=4419398688388885&ev=ViewContent&cd[value]=0.0000', method: 'GET' }],
      {
        firstPartyHost: 'sitio.test',
        jsCalls: [
          llamada('fbq', ['init', '4419398688388885']),
          llamada('fbq', ['track', 'ViewContent', { value: '0.0000' }]),
        ],
      }
    );
    const deMeta = analysis.hits.filter((h) => h.platform === 'meta' && h.event === 'ViewContent');
    expect(deMeta).toHaveLength(1);
    expect(deMeta[0]!.mechanism).not.toBe('js');
  });

  it('aporta el evento cuando la red no lo vio (caso Meta sin `tr`)', () => {
    const analysis = analyzeTrackingRequests([], {
      firstPartyHost: 'sitio.test',
      jsCalls: [llamada('fbq', ['init', '513568524516621']), llamada('fbq', ['track', 'PageView'])],
    });
    expect(analysis.hits).toHaveLength(2);
    expect(analysis.hits[1]).toMatchObject({ platform: 'meta', event: 'PageView', mechanism: 'js' });
  });
});
