/** Lo esperado de una plataforma se compara con lo que ella envía de verdad. */
import { expect, it } from 'vitest';
import { checkPlatformExpectations, countMatchingHits } from '../src/tracking/expectations.js';
import { analyzeTrackingRequests } from '../src/tracking/registry.js';
import type { TrackingHit } from '../src/tracking/types.js';

const hit = {
  platform: 'google_ads',
  accountId: '123456789',
  event: 'AbCdEfGh',
  params: {},
  bodyReadable: true,
  mechanism: 'img',
} as unknown as TrackingHit;

it('acepta el ID de Google Ads con su prefijo, aunque el envío lleve solo los números', () => {
  expect(
    checkPlatformExpectations([hit], [{ platform: 'google_ads', accountId: 'AW-123456789', event: 'AbCdEfGh' }])
  ).toEqual([]);
  expect(checkPlatformExpectations([hit], [{ platform: 'google_ads', accountId: 'AW-987654321' }])[0]).toContain(
    'otro ID'
  );
});

it('lee la moneda de GA4 y trata Purchase de TikTok como el nombre que envía su píxel', () => {
  const { hits } = analyzeTrackingRequests([
    {
      url: 'https://www.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&cid=1.2&en=purchase&cu=PEN',
      method: 'POST',
      resourceType: 'fetch',
      aborted: false,
    },
  ]);
  expect(
    checkPlatformExpectations(hits, [{ platform: 'ga4', event: 'purchase', params: { currency: 'PEN' } }])
  ).toEqual([]);
  expect(
    checkPlatformExpectations(
      [{ ...hit, platform: 'tiktok', event: 'CompletePayment' }],
      [{ platform: 'tiktok', event: 'Purchase' }]
    )
  ).toEqual([]);
});

it('verifica el envío de GA4 que lleva el evento en la URL y el cuerpo vacío, aunque la prueba lo detenga', () => {
  const expected = [
    { platform: 'ga4' as const, accountId: 'G-ABC1234567', event: 'button_click', params: { section: 'home' } },
  ];
  const send = (query: string) => ({
    url: `https://www.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&cid=1.2${query}`,
    method: 'POST',
    resourceType: 'fetch',
    aborted: true,
  });
  const check = (...queries: string[]) =>
    checkPlatformExpectations(analyzeTrackingRequests(queries.map(send)).hits, expected);

  expect(check('&en=page_view', '&en=button_click&ep.section=home')).toEqual([]);
  expect(check('&en=button_click&ep.section=otra')[0]).toContain('no trae los parámetros esperados');
  expect(check('&en=page_view')[0]).toContain('llevó otro evento');
  expect(check('&en=page_view', '')[0]).toContain('cambió antes de poder leerlo');
});

it('una llamada al píxel sin su envío no aprueba: queda sin comprobar', () => {
  const expected = [{ platform: 'meta' as const, event: 'Lead' }];
  const called = { ...hit, platform: 'meta', event: 'Lead', mechanism: 'js' } as TrackingHit;
  const sent = { ...called, mechanism: 'img' } as TrackingHit;

  expect(checkPlatformExpectations([called], expected)).toEqual([expect.stringMatching(/^Sin comprobar: .*meta/)]);
  expect(countMatchingHits([called], expected)).toBe(0);
  // Un envío de otro evento tampoco lo demuestra.
  expect(checkPlatformExpectations([called, { ...sent, event: 'PageView' }], expected)[0]).toMatch(/^Sin comprobar/);
  // Si tampoco se llamó con lo esperado, el problema es del tag.
  expect(checkPlatformExpectations([{ ...called, event: 'Otro' }], expected)[0]).toMatch(/No se vio ningún envío/);

  expect(checkPlatformExpectations([called, sent], expected)).toEqual([]);
  expect(countMatchingHits([called, sent], expected)).toBe(1);
});
