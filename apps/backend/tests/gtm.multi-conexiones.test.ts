/**
 * Varias conexiones de la MISMA plataforma en un contenedor (dos píxeles de Meta,
 * GA4 - Tienda y GA4 - Blog, dos partner IDs de LinkedIn…). Pedido explícito del
 * usuario (2026-09-19).
 *
 * `accountIdFromParams` decide con qué ID se valida el consentimiento al crear un
 * tag: tiene que salir de los parámetros del propio tag, no de "alguna conexión
 * de la plataforma".
 */
import { describe, expect, it } from 'vitest';
import { accountIdFromParams } from '../src/mcp/tools/gtm.tools.js';

describe('accountIdFromParams', () => {
  it('toma el Pixel ID de Meta', () => {
    expect(accountIdFromParams('meta', [{ key: 'pixelId', value: '513568524516621' }])).toBe('513568524516621');
  });

  it('en LinkedIn toma el Partner ID y no el conversion id del evento', () => {
    const parametros = [
      { key: 'conversionId', value: '9876543' },
      { key: 'partnerId', value: '5130040' },
    ];
    expect(accountIdFromParams('linkedin', parametros)).toBe('5130040');
  });

  it('toma el Project ID de Clarity y el Pixel ID de X', () => {
    expect(accountIdFromParams('clarity', [{ key: 'projectId', value: 'a6vutj66dx' }])).toBe('a6vutj66dx');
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
