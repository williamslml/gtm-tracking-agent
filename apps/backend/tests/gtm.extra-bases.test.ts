/**
 * Regla pedida por el usuario (2026-09-19): *"debe detectar si está instalado o
 * no … si está instalado simplemente no hace nada, si no, se crea"*.
 *
 * `missingExtraBases` es la decisión pura: qué bases extra (hoy la Vinculación de
 * conversiones de Ads/Floodlight) faltan de verdad en el contenedor.
 */
import { describe, expect, it } from 'vitest';
import { missingExtraBases } from '../src/mcp/tools/gtm.tools.js';
import { getPlatformSpec } from '../src/gtm/platform-catalog.js';

describe('missingExtraBases', () => {
  it('no pide nada si la Vinculación de conversiones ya está instalada', () => {
    expect(missingExtraBases(getPlatformSpec('google_ads'), ['googtag', 'gclidw'])).toEqual([]);
  });

  it('la pide cuando falta (y sólo ella)', () => {
    const faltantes = missingExtraBases(getPlatformSpec('google_ads'), ['googtag']);
    expect(faltantes.map((extra) => extra.tagType)).toEqual(['gclidw']);
  });

  it('la detecta sin importar el casing del tipo', () => {
    expect(missingExtraBases(getPlatformSpec('floodlight'), ['GCLIDW'])).toEqual([]);
  });

  it('Floodlight comparte la misma Vinculación que Ads (una sola sirve)', () => {
    const faltantes = missingExtraBases(getPlatformSpec('floodlight'), []);
    expect(faltantes.map((extra) => extra.tagType)).toEqual(['gclidw']);
  });

  it('una plataforma sin bases extra no pide nada', () => {
    expect(missingExtraBases(getPlatformSpec('meta'), ['cvt_5RM3Q'])).toEqual([]);
    expect(missingExtraBases(undefined, [])).toEqual([]);
  });

  it('las bases extra se declaran para Inicialización (regla del usuario)', () => {
    for (const plataforma of ['google_ads', 'floodlight'] as const) {
      for (const extra of getPlatformSpec(plataforma)?.extraBases ?? []) {
        expect(extra.triggerType).toBe('INIT');
      }
    }
  });
});
