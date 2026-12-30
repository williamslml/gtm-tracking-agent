/** Lo que se guarda o se muestra de un envío, sin datos personales. */
import { describe, expect, it } from 'vitest';
import { cleanAddress, cleanPairs, cleanValue } from '../src/qa/clean-value.js';

describe('datos personales en rutas y con varias codificaciones', () => {
  const page = 'https://sitio.com/cuenta/ana%2540mail.com/999-888-777?ref=ana@mail.com';
  const clean = 'https://sitio.com/cuenta/[oculto]/[oculto]?ref=[oculto]';

  it('la dirección de la página que viaja en un envío', () => {
    expect(cleanValue('dl', page)).toBe(clean);
    expect(cleanValue('dl', 'https://sitio.com/cliente/12345678')).toBe('https://sitio.com/cliente/[oculto]');
    expect(cleanValue('ep.path', '/cliente/12345678#/ver/ana@mail.com')).toBe('/cliente/[oculto]#/ver/[oculto]');
    expect(cleanValue('dl', 'https://ana:clave@sitio.com/a')).toBe('https://sitio.com/a');
  });

  it('codificada una, dos o tres veces', () => {
    let encoded = page;
    for (let level = 0; level < 3; level += 1) {
      encoded = encodeURIComponent(encoded);
      const shown = cleanPairs(`v=2&dl=${encoded}`);
      expect(shown).toBe(`v=2&dl=${clean}`);
    }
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
