/**
 * Reglas de la guarda de tráfico de la validación en vivo
 * (browser/live-traffic-guard.ts) y cómo se informa un evento que dependía de
 * un envío bloqueado (catalog/validation/live-check.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  installLiveTrafficGuard,
  isPlatformHitRequest,
  isSideEffectRequest,
} from '../src/browser/live-traffic-guard.js';
import {
  accountForBlockedSideEffects,
  ELEMENT_MISSING_REASON,
  SIDE_EFFECT_BLOCKED_REASON,
} from '../src/catalog/validation/live-check.js';
import type { NetworkCall, QASuiteResult } from '../src/browser/types.js';
import { redirectWatch } from './helpers/browser.js';

describe('isPlatformHitRequest', () => {
  it.each([
    ['GA4', 'https://region1.google-analytics.com/g/collect?v=2&tid=G-1&en=purchase', 'ping'],
    ['GA4 por google.com', 'https://www.google.com/ccm/collect?tid=G-1', 'image'],
    ['GA4 desde un dominio propio', 'https://metricas.tienda.com/g/collect?v=2', 'fetch'],
    ['Google Ads', 'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/', 'image'],
    ['Google Ads 1p', 'https://www.google.com/pagead/1p-conversion/123/', 'image'],
    ['Floodlight', 'https://123.fls.doubleclick.net/activityi;src=1;type=a;cat=b', 'document'],
    ['Meta', 'https://www.facebook.com/tr?id=1&ev=Purchase', 'image'],
    ['TikTok', 'https://analytics.tiktok.com/api/v2/pixel', 'fetch'],
    ['LinkedIn', 'https://px.ads.linkedin.com/collect?pid=1', 'image'],
    ['X', 'https://analytics.twitter.com/i/adsct?txn_id=1', 'image'],
    ['Bing', 'https://bat.bing.com/action/0?ti=1&evt=custom', 'image'],
    ['Clarity', 'https://e.clarity.ms/collect', 'xhr'],
  ])('bloquea el envío de %s', (_platform, url, resourceType) => {
    expect(isPlatformHitRequest(url, resourceType)).toBe(true);
  });

  it.each([
    ['gtm.js', 'https://www.googletagmanager.com/gtm.js?id=GTM-1'],
    ['gtag.js', 'https://www.googletagmanager.com/gtag/js?id=G-1'],
    ['fbevents.js', 'https://connect.facebook.net/en_US/fbevents.js'],
    ['bat.js', 'https://bat.bing.com/bat.js'],
    ['Clarity', 'https://www.clarity.ms/tag/abc'],
    ['insight.min.js', 'https://snap.licdn.com/li.lms-analytics/insight.min.js'],
  ])('deja cargar la librería %s (sin ella no habría hit que verificar)', (_name, url) => {
    expect(isPlatformHitRequest(url, 'script')).toBe(false);
  });

  it.each([
    ['Google Ads con fmt=4', 'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123/?random=1&fmt=4'],
    ['conversión de Google Ads', 'https://www.googleadservices.com/pagead/conversion/123/?label=abc'],
    ['X', 'https://analytics.twitter.com/1/i/adsct?type=javascript&txn_id=1'],
    ['Floodlight', 'https://ad.doubleclick.net/activity;src=1;type=a;cat=b'],
    ['Bing', 'https://bat.bing.com/action/0?ti=1'],
  ])('bloquea el envío de %s aunque viaje como script', (_name, url) => {
    expect(isPlatformHitRequest(url, 'script')).toBe(true);
  });

  it.each([
    ['conversion_async.js', 'https://www.googleadservices.com/pagead/conversion_async.js'],
    ['la configuración de Bing', 'https://bat.bing.com/p/action/1234567.js'],
    ['la configuración de Meta', 'https://connect.facebook.net/signals/config/123?v=2.9'],
    ['events.js de TikTok', 'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=ABC'],
    ['un script del sitio', 'https://tienda.com/api/v2/widget.js'],
  ])('deja cargar %s', (_name, url) => {
    expect(isPlatformHitRequest(url, 'script')).toBe(false);
  });

  it('no toca el resto del sitio ni otras rutas de google.com', () => {
    expect(isPlatformHitRequest('https://tienda.com/api/productos', 'fetch')).toBe(false);
    expect(isPlatformHitRequest('https://www.google.com/recaptcha/api2/anchor', 'document')).toBe(false);
    expect(isPlatformHitRequest('https://fonts.googleapis.com/css2', 'stylesheet')).toBe(false);
  });
});

describe('isSideEffectRequest', () => {
  it('solo deja pasar lecturas', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(isSideEffectRequest(method)).toBe(true);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(isSideEffectRequest(method)).toBe(false);
  });
});

function fakeRoute(url: string, method: string, resourceType: string, postData: string | null = null) {
  return {
    request: () => ({
      url: () => url,
      method: () => method,
      resourceType: () => resourceType,
      postData: () => postData,
    }),
    abort: vi.fn().mockResolvedValue(undefined),
    fallback: vi.fn().mockResolvedValue(undefined),
  };
}

describe('installLiveTrafficGuard', () => {
  it('captura el hit con su cuerpo y lo aborta; aborta los envíos al sitio; deja pasar el resto', async () => {
    let handler!: (route: ReturnType<typeof fakeRoute>) => Promise<void>;
    const context = {
      ...redirectWatch(),
      addInitScript: vi.fn().mockResolvedValue(undefined),
      exposeBinding: vi.fn(),
      route: vi.fn(async (_pattern: string, cb: typeof handler) => {
        handler = cb;
      }),
    };
    const networkCalls: NetworkCall[] = [];
    const log = await installLiveTrafficGuard(context as never, networkCalls);
    // `sendBeacon` pasa por la misma intercepción.
    expect(context.addInitScript).toHaveBeenCalledTimes(1);

    const hit = fakeRoute('https://region1.google-analytics.com/g/collect?v=2&tid=G-1', 'POST', 'ping', 'en=purchase');
    await handler(hit);
    expect(hit.abort).toHaveBeenCalledWith('blockedbyclient');
    expect(hit.fallback).not.toHaveBeenCalled();
    expect(networkCalls).toEqual([
      expect.objectContaining({ method: 'POST', body: 'en=purchase', resourceType: 'ping' }),
    ]);

    const order = fakeRoute('https://tienda.com/api/pedido?token=secreto', 'POST', 'fetch', '{"tarjeta":"x"}');
    await handler(order);
    expect(order.abort).toHaveBeenCalled();
    // Sin query ni cuerpo en el registro.
    expect(log.blockedSiteRequests).toEqual([{ method: 'POST', url: 'https://tienda.com/api/pedido' }]);

    const page = fakeRoute('https://tienda.com/productos', 'GET', 'document');
    await handler(page);
    expect(page.fallback).toHaveBeenCalled();
    expect(page.abort).not.toHaveBeenCalled();
    expect(log.blockedPlatformHits).toEqual([
      { method: 'POST', url: 'https://region1.google-analytics.com/g/collect' },
    ]);
  });
});

it('anota un envío real al sitio solo si salió durante las acciones', async () => {
  let handler!: (route: ReturnType<typeof fakeRoute>) => Promise<void>;
  const context = {
    ...redirectWatch(),
    addInitScript: vi.fn().mockResolvedValue(undefined),
    route: vi.fn(async (_pattern: string, cb: typeof handler) => {
      handler = cb;
    }),
  };
  const log = await installLiveTrafficGuard(context as never, [], { blockSiteWrites: false });
  await handler(fakeRoute('https://tienda.com/api/visita', 'POST', 'fetch'));
  expect(log.sentToSite).toBe(false);

  log.isActing = true;
  await handler(fakeRoute('https://tienda.com/productos', 'GET', 'document'));
  await handler(fakeRoute('https://region1.google-analytics.com/g/collect', 'POST', 'ping'));
  await handler(fakeRoute('https://o1.ingest.sentry.io/api/1/envelope/', 'POST', 'fetch'));
  expect(log.sentToSite).toBe(false);

  await handler(fakeRoute('https://tienda.com/api/pedido', 'POST', 'fetch'));
  expect(log.sentToSite).toBe(true);
});

describe('accountForBlockedSideEffects', () => {
  const result = (blocked: number): QASuiteResult => ({
    itemId: 'i',
    sessionId: 's',
    passed: false,
    expectedEvent: 'x',
    observedDataLayer: [],
    liveTraffic: {
      blockedPlatformHits: [],
      blockedSiteRequests: Array.from({ length: blocked }, () => ({ method: 'POST', url: 'https://tienda.com/api' })),
    },
  });

  it('si el evento no llegó y se bloqueó un envío al sitio, no lo marca fallido: pide revisarlo a mano', () => {
    const explained = { outcome: 'failed' as const, reason: 'El evento no llegó.' };
    expect(accountForBlockedSideEffects(explained, result(1))).toEqual({
      outcome: 'unavailable',
      reason: SIDE_EFFECT_BLOCKED_REASON,
    });
    expect(accountForBlockedSideEffects(explained, result(0))).toEqual(explained);
  });

  it('un elemento que ya no existe sigue siendo un fallo concluyente', () => {
    const explained = { outcome: 'failed' as const, reason: ELEMENT_MISSING_REASON };
    expect(accountForBlockedSideEffects(explained, result(2))).toEqual(explained);
  });
});
