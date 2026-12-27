/** Varias conexiones de la misma plataforma: el ID se toma de los parámetros del propio tag. */
import { describe, expect, it } from 'vitest';
import { accountIdFromParams } from '../src/mcp/tools/gtm.tools.js';

describe('accountIdFromParams', () => {
  it('toma el Pixel ID de Meta', () => {
    expect(accountIdFromParams('meta', [{ key: 'pixelId', value: '900000000000001' }])).toBe('900000000000001');
  });

  it('en LinkedIn toma el Partner ID y no el conversion id del evento', () => {
    const parametros = [
      { key: 'conversionId', value: '9876543' },
      { key: 'partnerId', value: '9000001' },
    ];
    expect(accountIdFromParams('linkedin', parametros)).toBe('9000001');
  });

  it('toma el Project ID de Clarity y el Pixel ID de X', () => {
    expect(accountIdFromParams('clarity', [{ key: 'projectId', value: 't0estt01es' }])).toBe('t0estt01es');
    expect(accountIdFromParams('x_ads', [{ key: 'pixelId', value: 'o1abc' }])).toBe('o1abc');
  });

  it('ignora los valores vacíos o de otro tipo', () => {
    expect(accountIdFromParams('meta', [{ key: 'pixelId', value: '   ' }])).toBeUndefined();
    expect(accountIdFromParams('meta', [{ key: 'pixelId', value: 123 }])).toBeUndefined();
  });

  it('sin plataforma o sin parámetros no inventa nada', () => {
    expect(accountIdFromParams(undefined, [{ key: 'pixelId', value: 'x' }])).toBeUndefined();
    expect(accountIdFromParams('meta', [])).toBeUndefined();
  });
});
