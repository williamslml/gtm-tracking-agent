/** Lo que se guarda o se muestra de un envío, sin datos personales. */
import { describe, expect, it } from 'vitest';
import { cleanAddress, cleanPairs, cleanResult, cleanValue } from '../src/qa/clean-value.js';

describe('datos personales en rutas y con varias codificaciones', () => {
  const page = 'https://sitio.com/cuenta/ana%2540mail.com/999-888-777?ref=ana@mail.com';
  const clean = 'https://sitio.com/cuenta/[oculto]/[oculto]?ref=[oculto]';

  it('la dirección de la página que viaja en un envío', () => {
    expect(cleanValue('dl', page)).toBe(clean);
    expect(cleanValue('dl', 'https://sitio.com/cliente/12345678')).toBe('https://sitio.com/cliente/[oculto]');
    expect(cleanValue('ep.path', '/cliente/12345678#/ver/ana@mail.com')).toBe('/cliente/[oculto]#/ver/[oculto]');
    expect(cleanValue('dl', 'https://ana:clave@sitio.com/a')).toBe('https://sitio.com/a');
    expect(cleanValue('dl', 'https://sitio.com/reset-password/k3jXa9/fin')).toBe(
      'https://sitio.com/reset-password/[oculto]/fin'
    );
    expect(cleanValue('dl', 'https://sitio.com/reset-password/gracias')).toBe(
      'https://sitio.com/reset-password/gracias'
    );
  });

  it('codificada una, dos o tres veces', () => {
    let encoded = page;
    for (let level = 0; level < 3; level += 1) {
      encoded = encodeURIComponent(encoded);
      const shown = cleanPairs(`v=2&dl=${encoded}`);
      expect(shown).toBe(`v=2&dl=${clean}`);
    }
  });

  it('un objeto que viaja entero en un parámetro', () => {
    const packed = encodeURIComponent('{"telefono":"987654321","plan":"oro"}');
    expect(cleanPairs(`ev=Lead&cd=${packed}`)).toBe('ev=Lead&cd={"telefono":"[oculto]","plan":"oro"}');
    expect(cleanAddress(`https://plataforma.com/tr?cd=${packed}`)).not.toContain('987654321');
    const plain = `cd=${encodeURIComponent('{"plan":"oro"}')}`;
    expect(cleanPairs(plain)).toBe(plain);
    expect(cleanPairs('cd={a={b={telefono=987654321')).not.toContain('987654321');
  });

  it('no toca una página ni la dirección de una plataforma', () => {
    expect(cleanValue('dl', 'https://sitio.com/blog/2025/guia-de-10-pasos')).toBe(
      'https://sitio.com/blog/2025/guia-de-10-pasos'
    );
    expect(cleanAddress('https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123456789/?label=x')).toBe(
      'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123456789/?label=x'
    );
  });
});

it('el resultado de una prueba no lleva datos personales y conserva la cuenta de la plataforma', () => {
  const url =
    'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123456789/?dl=https%3A%2F%2Fsitio.com%2Fu%2F987654321';
  const shown = cleanResult({
    itemId: 'uno',
    sessionId: 'b0f6a7a0-0000-4000-8000-123456789012',
    passed: false,
    expectedEvent: 'compra',
    observedDataLayer: [{ event: 'compra', email: 'ana@mail.com', user: { telefono: '999888777' }, total: 50 }],
    error: 'Falta el dato de ana@mail.com',
    pageErrors: ['TypeError en https://sitio.com/u/ana%40mail.com'],
    tracking: {
      hits: [
        { platform: 'google_ads', event: 'compra', params: { em: 'ana@mail.com' }, request: { url, method: 'GET' } },
      ],
    },
    liveTraffic: { blockedPlatformHits: [{ method: 'GET', url: url.split('?')[0] }], blockedSiteRequests: [] },
  } as never);
  const text = JSON.stringify(shown);
  for (const personal of ['ana@', 'ana%40', '999888777', '987654321']) expect(text).not.toContain(personal);
  expect(shown).toMatchObject({
    sessionId: 'b0f6a7a0-0000-4000-8000-123456789012',
    observedDataLayer: [{ event: 'compra', total: 50 }],
    liveTraffic: { blockedPlatformHits: [{ url: expect.stringContaining('/123456789/') }] },
  });
  expect(text).toContain('/viewthroughconversion/123456789/');
});
