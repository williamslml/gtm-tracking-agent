import { describe, expect, it } from 'vitest';
import { suggestPlatforms } from '../src/gtm/platform-suggestions.js';

const tag = (name: string, value: string) => ({ name, parameter: [{ key: 'html', type: 'template', value }] });

describe('suggestPlatforms', () => {
  it('encuentra los ID que ya usan las etiquetas, una sola vez cada uno', () => {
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

  it('no toma como ID un número suelto ni una referencia a variable', () => {
    expect(suggestPlatforms([tag('Otra', 'var id = 123456789012345; {{G-ABC1234567}}')])).toEqual([]);
  });
});
