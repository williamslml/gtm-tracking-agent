import { describe, expect, it } from 'vitest';
import { suggestPlatforms } from '../src/gtm/platform-suggestions.js';

const tag = (name: string, value: string) => ({ name, parameter: [{ key: 'html', type: 'template', value }] });

describe('suggestPlatforms', () => {
  it('encuentra los ID que ya usan los tags, una sola vez cada uno', () => {
    const tags = [
      tag('Google', 'G-ABC1234567 AW-123456789'),
      tag('Meta base', "fbq('init', '123456789012345');"),
      tag('Meta otra vez', "fbq('init','123456789012345')"),
      tag('LinkedIn', '_linkedin_partner_id = "55555";'),
    ];
    expect(suggestPlatforms(tags)).toEqual([
      { platform: 'ga4', platformId: 'G-ABC1234567', tagName: 'Google' },
      { platform: 'google_ads', platformId: 'AW-123456789', tagName: 'Google' },
      { platform: 'meta', platformId: '123456789012345', tagName: 'Meta base' },
      { platform: 'linkedin', platformId: '55555', tagName: 'LinkedIn' },
    ]);
  });

  it('reconoce Bing y las plantillas de la galería por su propio campo', () => {
    const templates = [
      {
        templateId: '9',
        galleryReference: {
          owner: 'facebook',
          repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
          galleryTemplateId: 'ABC12',
        },
      },
    ];
    const tags = [
      { name: 'UET', type: 'baut', parameter: [{ key: 'tagId', value: '900001' }] },
      { name: 'Meta', type: 'cvt_ABC12', parameter: [{ key: 'pixelId', value: '900000000000001' }] },
      { name: 'Meta variable', type: 'cvt_1_9', parameter: [{ key: 'pixelId', value: '{{Pixel}}' }] },
      { name: 'Otra', type: 'cvt_ZZZ', parameter: [{ key: 'pixelId', value: '5' }] },
    ];
    expect(suggestPlatforms(tags, templates)).toEqual([
      { platform: 'bing', platformId: '900001', tagName: 'UET' },
      { platform: 'meta', platformId: '900000000000001', tagName: 'Meta' },
    ]);
  });

  it('reconoce las conversiones de Google, que guardan solo los números', () => {
    const tags = [
      { name: 'Ads', type: 'awct', parameter: [{ key: 'conversionId', value: '123456789' }] },
      { name: 'Floodlight', type: 'fls', parameter: [{ key: 'advertiserId', value: '7654321' }] },
    ];
    expect(suggestPlatforms(tags)).toEqual([
      { platform: 'google_ads', platformId: 'AW-123456789', tagName: 'Ads' },
      { platform: 'floodlight', platformId: 'DC-7654321', tagName: 'Floodlight' },
    ]);
  });

  it('no toma como ID un número suelto ni una referencia a variable', () => {
    expect(suggestPlatforms([tag('Otra', 'var id = 123456789012345; {{G-ABC1234567}}')])).toEqual([]);
  });
});
