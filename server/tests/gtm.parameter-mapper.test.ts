/** Parámetros de GTM traducidos a `{name, source, type}`. */
import { describe, it, expect } from 'vitest';
import { mapGtmParameterToCatalogParameter, mapGtmParameters } from '../src/gtm/parameter-mapper.js';

describe('mapGtmParameterToCatalogParameter', () => {
  it('mapea key→name, y una referencia de variable {{...}} a source', () => {
    const result = mapGtmParameterToCatalogParameter({
      key: 'currency',
      value: '{{DLV - currency}}',
      type: 'template',
    });

    expect(result).toEqual({ name: 'currency', source: 'DLV - currency', type: 'string' });
  });

  it('sin referencia de variable, source es el valor literal tal cual', () => {
    const result = mapGtmParameterToCatalogParameter({ key: 'fixed_value', value: 'USD', type: 'template' });

    expect(result).toEqual({ name: 'fixed_value', source: 'USD', type: 'string' });
  });

  it('mapea el type de GTM al tipo de negocio: boolean, integer→number, list→array, map→object', () => {
    expect(mapGtmParameterToCatalogParameter({ key: 'a', value: 'true', type: 'boolean' })?.type).toBe('boolean');
    expect(mapGtmParameterToCatalogParameter({ key: 'b', value: '3', type: 'integer' })?.type).toBe('number');
    expect(mapGtmParameterToCatalogParameter({ key: 'c', value: undefined, type: 'list' })?.type).toBe('array');
    expect(mapGtmParameterToCatalogParameter({ key: 'd', value: undefined, type: 'map' })?.type).toBe('object');
  });

  it('descarta referencias internas de GTM a otro trigger/tag (no son datos del evento)', () => {
    expect(mapGtmParameterToCatalogParameter({ key: 'triggerId', value: '1', type: 'trigger_reference' })).toBeNull();
    expect(mapGtmParameterToCatalogParameter({ key: 'tagId', value: '2', type: 'tag_reference' })).toBeNull();
  });

  it('sin key, no es un parámetro válido', () => {
    expect(mapGtmParameterToCatalogParameter({ value: 'x', type: 'template' })).toBeNull();
  });
});

describe('mapGtmParameters', () => {
  it('filtra los null (referencias internas) y mapea el resto', () => {
    const result = mapGtmParameters([
      { key: 'value', value: '{{DLV - value}}', type: 'template' },
      { key: 'triggerId', value: '1', type: 'trigger_reference' },
    ]);

    expect(result).toEqual([{ name: 'value', source: 'DLV - value', type: 'string' }]);
  });

  it('sin parámetros (undefined), devuelve un array vacío', () => {
    expect(mapGtmParameters(undefined)).toEqual([]);
  });

  /**
   * Forma REAL de un tag de evento de GA4 (confirmada contra Schema$Parameter
   * de googleapis) — "Event Parameters" es `type: 'list'` de filas `type: 'map'`
   * con dos entradas {name, value}, no parámetros planos. Sin este caso, cada
   * tag de GA4 real perdía sus parámetros de evento por completo.
   */
  it('expande una tabla nombre/valor real de GA4 ("Event Parameters") a parámetros individuales', () => {
    const result = mapGtmParameters([
      {
        type: 'list',
        key: 'eventSettingsTable',
        list: [
          {
            type: 'map',
            map: [
              { type: 'template', key: 'name', value: 'currency' },
              { type: 'template', key: 'value', value: '{{DLV - currency}}' },
            ],
          },
          {
            type: 'map',
            map: [
              { type: 'template', key: 'name', value: 'value' },
              { type: 'template', key: 'value', value: '{{DLV - value}}' },
            ],
          },
        ],
      },
    ]);

    expect(result).toEqual([
      { name: 'currency', source: 'DLV - currency', type: 'string' },
      { name: 'value', source: 'DLV - value', type: 'string' },
    ]);
  });

  it('expande la tabla de ajustes del evento, con columnas parameter y parameterValue', () => {
    const result = mapGtmParameters([
      {
        type: 'list',
        key: 'eventSettingsTable',
        list: [
          {
            type: 'map',
            map: [
              { type: 'template', key: 'parameter', value: 'currency' },
              { type: 'template', key: 'parameterValue', value: '{{DLV - currency}}' },
            ],
          },
        ],
      },
    ]);
    expect(result).toEqual([{ name: 'currency', source: 'DLV - currency', type: 'string' }]);
  });

  it('una lista que NO es tabla nombre/valor (sin key "name" en sus filas) no se expande, queda como un solo parámetro tipo array', () => {
    const result = mapGtmParameters([
      { type: 'list', key: 'otraLista', list: [{ type: 'template', key: 'x', value: '1' }] },
    ]);

    expect(result).toEqual([{ name: 'otraLista', source: '', type: 'array' }]);
  });

  it('descarta filas de la tabla que no respeten la convención (map sin key "name")', () => {
    const result = mapGtmParameters([
      {
        type: 'list',
        key: 'eventSettingsTable',
        list: [
          {
            type: 'map',
            map: [
              { type: 'template', key: 'name', value: 'currency' },
              { type: 'template', key: 'value', value: 'USD' },
            ],
          },
          { type: 'map', map: [{ type: 'template', key: 'name', value: undefined }] },
        ],
      },
    ]);

    expect(result).toEqual([{ name: 'currency', source: 'USD', type: 'string' }]);
  });
});
