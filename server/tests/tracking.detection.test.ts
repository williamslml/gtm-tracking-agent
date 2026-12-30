/**
 * Detección de tracking por red (ver `src/tracking/`).
 *
 * Las URLs de los casos positivos son **reales** (capturadas de nuestra corrida
 * de QA contra el sitio de prueba), y los casos negativos cubren las colisiones
 * que evitan falsos positivos (Clarity con `/g/collect`, el beacon de microdata
 * de Meta, un host de GTM que no es un hit).
 */
import { describe, expect, it } from 'vitest';
import { parsePayload } from '../src/tracking/payload.js';
import { analyzeTrackingRequests } from '../src/tracking/registry.js';
import { checkPlatformExpectations } from '../src/tracking/expectations.js';
import { ga4Provider } from '../src/tracking/providers/google.js';
import { metaPixelProvider } from '../src/tracking/providers/meta.js';
import { tiktokProvider } from '../src/tracking/providers/tiktok.js';
import type { TrackingHit, TrackingRequest } from '../src/tracking/types.js';

const req = (over: Partial<TrackingRequest> & { url: string }): TrackingRequest => ({
  method: 'GET',
  ...over,
});

describe('parsePayload', () => {
  it('separa los hits agrupados de GA4 (`\\r\\n`) en batches independientes', () => {
    const payload = parsePayload(
      req({
        url: 'https://www.google-analytics.com/g/collect?tid=G-PRUEBA0001',
        method: 'POST',
        body: 'en=page_view&ep.section=home\r\nen=button_click&ep.section=hero',
      })
    );

    expect(payload.batches).toHaveLength(2);
    expect(payload.batches[0]).toMatchObject({ en: 'page_view', 'ep.section': 'home' });
    expect(payload.batches[1]).toMatchObject({ en: 'button_click', 'ep.section': 'hero' });
    // El query se conserva en cada batch.
    expect(payload.batches[1].tid).toBe('G-PRUEBA0001');
  });

  it('aplana un cuerpo JSON anidado con paths (TikTok)', () => {
    const payload = parsePayload(
      req({
        url: 'https://analytics.tiktok.com/api/v1/track',
        method: 'POST',
        body: JSON.stringify({ event: 'CompletePayment', context: { pixel: { code: 'CFICTICIO000000000000' } } }),
      })
    );

    expect(payload.params).toMatchObject({ event: 'CompletePayment', 'context.pixel.code': 'CFICTICIO000000000000' });
  });

  it('marca el cuerpo como ilegible cuando la request quedó abortada', () => {
    const payload = parsePayload(
      req({ url: 'https://www.google-analytics.com/g/collect', method: 'POST', aborted: true, body: '' })
    );

    expect(payload.bodyReadable).toBe(false);
  });

  it('infiere el mecanismo desde el resourceType (beacon/fetch/img)', () => {
    expect(parsePayload(req({ url: 'https://x.test/a', resourceType: 'ping' })).mechanism).toBe('beacon');
    expect(parsePayload(req({ url: 'https://x.test/a', resourceType: 'image' })).mechanism).toBe('img');
    expect(parsePayload(req({ url: 'https://x.test/a', resourceType: 'fetch' })).mechanism).toBe('fetch');
  });
});

describe('providers (match + parse)', () => {
  it('GA4: reconoce el hit real, toma tid y saca el prefijo `ep.` de los parámetros', () => {
    const request = req({
      url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-PRUEBA0001&en=button_click_hero_comenzar_a_estudiar&ep.section=home',
      resourceType: 'fetch',
    });
    const payload = parsePayload(request);
    const match = ga4Provider.match(request, payload);
    const parsed = ga4Provider.parse(request, payload);

    expect(match?.confidence).toBeGreaterThanOrEqual(0.8);
    expect(parsed).toMatchObject({
      accountId: 'G-PRUEBA0001',
      event: 'button_click_hero_comenzar_a_estudiar',
      params: { section: 'home' },
    });
  });

  it('NO confunde un hit de Clarity (`clarity.ms/*collect`) con GA4', () => {
    const request = req({ url: 'https://c.clarity.ms/collect?projectId=abc123&v=2' });
    const payload = parsePayload(request);

    expect(ga4Provider.match(request, payload)).toBeNull();
  });

  it('Meta: el hit `POST /tr/` en multipart/form-data también se detecta (real)', () => {
    // Forma REAL capturada en producción: Meta ya no manda solo el
    // `GET /tr?id=…&ev=…`, también hace POST del mismo contenido como multipart.
    const body =
      '------WebKitFormBoundaryAbc123\r\n' +
      'Content-Disposition: form-data; name="id"\r\n\r\n' +
      '891441843569202\r\n' +
      '------WebKitFormBoundaryAbc123\r\n' +
      'Content-Disposition: form-data; name="ev"\r\n\r\n' +
      'PageView\r\n' +
      '------WebKitFormBoundaryAbc123\r\n' +
      'Content-Disposition: form-data; name="dl"\r\n\r\n' +
      'https://www.sitio-de-referencia.com/apuestas-deportivas/\r\n' +
      '------WebKitFormBoundaryAbc123--\r\n';
    const request = req({ url: 'https://www.facebook.com/tr/', method: 'POST', resourceType: 'fetch', body });
    const payload = parsePayload(request);
    const parsed = metaPixelProvider.parse(request, payload);
    expect(metaPixelProvider.match(request, payload)?.confidence).toBeGreaterThanOrEqual(0.8);
    expect(parsed.accountId).toBe('891441843569202');
    expect(parsed.event).toBe('PageView');
    expect(parsed.params.dl).toBe('https://www.sitio-de-referencia.com/apuestas-deportivas/');
  });

  it('Meta: sin `ev` el hit se asume PageView (la base de Meta es un PageView)', () => {
    const request = req({ url: 'https://www.facebook.com/tr?id=4419398688388885' });
    const parsed = metaPixelProvider.parse(request, parsePayload(request));
    expect(parsed.event).toBe('PageView');
  });

  it('Meta: `PageView` es nativo y no se reporta como custom (regresión real)', () => {
    // La lista del catálogo viene en snake_case (`page_view`) y el hit manda
    // `PageView`: sin normalizar, el PageView de la base se avisaba como "evento
    // no nativo" en TODAS las corridas.
    const request = req({ url: 'https://www.facebook.com/tr?id=891441843569202&ev=PageView' });
    const payload = parsePayload(request);
    const parsed = metaPixelProvider.parse(request, payload);
    const hit = {
      platform: 'meta',
      accountId: parsed.accountId,
      event: parsed.event,
      params: parsed.params,
    } as TrackingHit;
    expect(metaPixelProvider.validate(hit)).toEqual([]);
    const custom = { ...hit, event: 'RegistroExitoso' } as TrackingHit;
    expect(metaPixelProvider.validate(custom)[0]).toMatch(/evento no nativo/);
  });

  it('NO confunde el beacon de microdata de Meta con un evento del tag', () => {
    const request = req({ url: 'https://www.facebook.com/tr?id=111222333444555&ev=microdata' });
    const payload = parsePayload(request);

    expect(metaPixelProvider.match(request, payload)).toBeNull();
  });

  it('Meta: exige Pixel ID numérico y saca los parámetros custom (`cd[...]`)', () => {
    const request = req({
      url: 'https://www.facebook.com/tr?id=111222333444555&ev=Purchase&cd[value]=10&cd[currency]=USD',
    });
    const payload = parsePayload(request);
    const parsed = metaPixelProvider.parse(request, payload);

    expect(metaPixelProvider.match(request, payload)?.confidence).toBeGreaterThanOrEqual(0.8);
    expect(parsed).toMatchObject({
      accountId: '111222333444555',
      event: 'Purchase',
      params: { value: '10', currency: 'USD' },
    });
  });

  it('TikTok: lee el evento y el pixel del cuerpo JSON, y avisa si el cuerpo no se pudo leer', () => {
    const request = req({
      url: 'https://analytics.tiktok.com/api/v1/track',
      method: 'POST',
      body: JSON.stringify({ event: 'CompletePayment', context: { pixel: { code: 'CFICTICIO000000000000' } } }),
    });
    const payload = parsePayload(request);
    const parsed = tiktokProvider.parse(request, payload);
    const hit = {
      platform: 'tiktok',
      label: 'TikTok',
      category: 'advertising',
      accountId: parsed.accountId,
      event: parsed.event,
      params: parsed.params,
      confidence: 1,
      matched: [],
      mechanism: payload.mechanism,
      bodyReadable: false,
      request: { url: request.url, method: request.method },
      problems: [],
    } as TrackingHit;

    expect(parsed).toMatchObject({ accountId: 'CFICTICIO000000000000', event: 'CompletePayment' });
    expect(tiktokProvider.validate(hit).join(' ')).toMatch(/No se pudo leer el envío de TikTok/);
  });

  it('TikTok: cargar la librería del píxel no es un envío', () => {
    const { hits } = analyzeTrackingRequests([
      req({ url: 'https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=CFICTICIO000000000000&lib=ttq' }),
    ]);
    expect(hits).toEqual([]);
  });

  it('Meta: el registro de atribución que acompaña al envío no cuenta como otro evento', () => {
    const query = 'id=111222333444555&ev=Purchase&cd[value]=10';
    const { hits } = analyzeTrackingRequests([
      req({ url: `https://www.facebook.com/tr/?${query}` }),
      req({ url: `https://www.facebook.com/privacy_sandbox/pixel/register/trigger/?${query}` }),
      req({ url: 'https://www.facebook.com/tr/?id=111222333444555&ev=Microdata' }),
    ]);
    expect(hits.map((hit) => hit.event)).toEqual(['Purchase']);
  });

  it('Floodlight: lee todas las variables propias, con su valor decodificado', () => {
    const { hits } = analyzeTrackingRequests([
      req({
        url: 'https://1234567.fls.doubleclick.net/activityi;src=1234567;type=conv;cat=lead;ord=9;u1=Plan%20Oro;u7=https%3A%2F%2Fa.com%2F%3Fx%3D1;u8=a=b',
      }),
    ]);
    expect(hits[0]).toMatchObject({
      accountId: '1234567',
      event: 'lead',
      params: { u1: 'Plan Oro', u7: 'https://a.com/?x=1', u8: 'a=b' },
    });
  });

  it('reconoce el resto de las plataformas por su hit real', () => {
    const casos: Array<[string, string, string]> = [
      ['https://px.ads.linkedin.com/collect?pid=1234567&conversionId=9876543', 'linkedin', '9876543'],
      ['https://bat.bing.com/action/0?ti=123456789&ea=RegistroExitoso&ec=lead', 'bing_uet', 'RegistroExitoso'],
      [
        'https://www.googleadservices.com/pagead/conversion/123456789/?label=AbCdEfGhIj&value=10&currency_code=USD',
        'google_ads',
        'AbCdEfGhIj',
      ],
      ['https://fls.doubleclick.net/activityi;src=1234567;type=conv;cat=lead;ord=9', 'floodlight', 'lead'],
      [
        'https://analytics.twitter.com/i/adsct?txn_id=o1234&p_id=TwitterPurchase&tw_sale_amount=25',
        'x_ads',
        'TwitterPurchase',
      ],
      ['https://www.clarity.ms/tag/abcdef1234', 'clarity', 'Library Load'],
    ];

    for (const [url, platform, event] of casos) {
      const request = req({ url, resourceType: 'image' });
      const payload = parsePayload(request);
      const analysis = analyzeTrackingRequests([request], { firstPartyHost: 'midominio.com' });
      const hit = analysis.hits.find((candidate) => candidate.platform === platform);

      expect(hit, `${platform} no detectado (payload: ${JSON.stringify(payload.params)})`).toBeDefined();
      expect(hit?.event).toBe(event);
    }
  });
});

describe('registry', () => {
  it('reporta terceros no reconocidos y vendors conocidos, y no cuenta la primera parte', () => {
    const analysis = analyzeTrackingRequests(
      [
        req({ url: 'https://static.hotjar.com/c/hotjar-123.js', resourceType: 'script' }),
        req({ url: 'https://api.desconocido.com/collect?x=1', resourceType: 'fetch' }),
        req({ url: 'https://midominio.com/app.js', resourceType: 'script' }),
        req({ url: 'https://cdn.jsdelivr.net/npm/x.js', resourceType: 'script' }),
      ],
      { firstPartyHost: 'midominio.com' }
    );

    expect(analysis.knownVendors[0]).toMatchObject({ host: 'static.hotjar.com', label: 'Hotjar' });
    expect(analysis.unknownRequests[0]).toMatchObject({ host: 'api.desconocido.com', count: 1 });
    expect(analysis.unknownRequests.some((entry) => entry.host === 'midominio.com')).toBe(false);
    expect(analysis.unknownRequests.some((entry) => entry.host === 'cdn.jsdelivr.net')).toBe(false);
  });

  it('emite un hit por cada evento cuando GA4 agrupa varios en un POST', () => {
    const analysis = analyzeTrackingRequests(
      [
        req({
          url: 'https://www.google-analytics.com/g/collect?tid=G-PRUEBA0001',
          method: 'POST',
          resourceType: 'ping',
          body: 'en=page_view\r\nen=button_click&ep.section=home',
        }),
      ],
      { firstPartyHost: 'midominio.com' }
    );

    const ga4 = analysis.hits.filter((hit) => hit.platform === 'ga4');
    expect(ga4.map((hit) => hit.event)).toEqual(['page_view', 'button_click']);
    expect(ga4[0].mechanism).toBe('beacon');
    expect(ga4[1].params).toMatchObject({ section: 'home' });
  });

  it('cuenta los cuerpos abortados de un POST', () => {
    const analysis = analyzeTrackingRequests(
      [
        req({ url: 'https://www.google-analytics.com/g/collect', method: 'POST', aborted: true }),
        req({ url: 'https://www.google-analytics.com/g/collect', method: 'POST', body: 'en=page_view' }),
      ],
      { firstPartyHost: 'midominio.com' }
    );

    expect(analysis.abortedBodies).toBe(1);
  });
});

describe('checkPlatformExpectations', () => {
  const hit = (over: Partial<TrackingHit>): TrackingHit =>
    ({
      platform: 'ga4',
      label: 'GA4',
      category: 'analytics',
      accountId: 'G-PRUEBA0001',
      event: 'button_click',
      params: { section: 'home' },
      confidence: 0.95,
      matched: [],
      mechanism: 'fetch',
      bodyReadable: true,
      request: { url: 'https://www.google-analytics.com/g/collect', method: 'GET' },
      problems: [],
      ...over,
    }) as TrackingHit;

  it('pasa cuando el hit coincide en plataforma, cuenta, evento y parámetros', () => {
    const problems = checkPlatformExpectations(
      [hit({})],
      [{ platform: 'ga4', accountId: 'G-PRUEBA0001', event: 'button_click', params: { section: 'home' } }]
    );

    expect(problems).toEqual([]);
  });

  it('avisa claro cuando no hay hit de esa plataforma', () => {
    expect(checkPlatformExpectations([], [{ platform: 'meta' }])[0]).toMatch(/No se vio ningún envío de meta/);
  });

  it('avisa cuando el ID no coincide', () => {
    const problems = checkPlatformExpectations(
      [hit({ accountId: 'G-OTRO123456' })],
      [{ platform: 'ga4', accountId: 'G-PRUEBA0001' }]
    );

    expect(problems[0]).toMatch(/con otro ID/);
  });

  it('distingue "el cuerpo quedó abortado" de "el evento no coincide"', () => {
    const abortado = checkPlatformExpectations(
      [hit({ bodyReadable: false, event: null, params: {} })],
      [{ platform: 'ga4', accountId: 'G-PRUEBA0001', event: 'button_click' }]
    );
    expect(abortado[0]).toMatch(/cambió antes de poder leerlo/);

    const otroEvento = checkPlatformExpectations(
      [hit({ event: 'otro_evento' })],
      [{ platform: 'ga4', event: 'button_click' }]
    );
    expect(otroEvento[0]).toMatch(/llevó otro evento/);
  });
});

describe('X Ads', () => {
  const tco = 'https://t.co/i/adsct?txn_id=o1234&p_id=Twitter&events=%5B%22lead%22%5D';
  const twitter = 'https://analytics.twitter.com/1/i/adsct?txn_id=o1234&p_id=Twitter&events=%5B%22lead%22%5D';
  const hitsOf = (...urls: string[]) =>
    analyzeTrackingRequests(urls.map((url) => req({ url, resourceType: 'image' }))).hits;

  it('la carga de la librería no es un envío', () => {
    expect(hitsOf('https://static.ads-twitter.com/uwt.js')).toEqual([]);
  });

  it('el mismo evento hacia t.co y analytics.twitter.com es un solo envío, y dos eventos son dos', () => {
    expect(hitsOf(tco, twitter)).toHaveLength(1);
    expect(hitsOf(tco, twitter, twitter, tco)).toHaveLength(2);
    expect(hitsOf(twitter, twitter)).toHaveLength(2);
  });
});

describe('GA4 sin prefijo', () => {
  it('la página, su título, el referrer, el idioma y el usuario se leen con su nombre', () => {
    const url =
      'https://www.google-analytics.com/g/collect?tid=G-PRUEBA0001&en=page_view&dl=https%3A%2F%2Fsitio.test%2Fa&dt=Inicio&dr=https%3A%2F%2Fotro.test%2F&ul=es-pe&uid=u-1';
    const [hit] = analyzeTrackingRequests([req({ url })]).hits;
    expect(hit!.params).toEqual({
      page_location: 'https://sitio.test/a',
      page_title: 'Inicio',
      page_referrer: 'https://otro.test/',
      language: 'es-pe',
      user_id: 'u-1',
    });
  });
});
