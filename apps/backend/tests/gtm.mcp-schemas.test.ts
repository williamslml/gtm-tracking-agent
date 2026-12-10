/**
 * Schema de parámetros de GTM (`gtmParameterSchema`, `mcp/server.ts`).
 *
 * Regresión del gap real: el schema era plano (`{type, key, value}`), así que
 * el modelo no podía mandar `list`/`map` anidados y por lo tanto no se podía
 * crear un `eventParameters` de GA4 (`gaawe`) ni los campos de una plantilla
 * de terceros. La API sí los soporta (`Schema$Parameter` en
 * googleapis/.../tagmanager/v2.d.ts).
 */
import { describe, it, expect } from 'vitest';

import { gtmParameterSchema, tagConfigSchema } from '../src/mcp/server.js';
import { tagConfigToPayload } from '../src/gtm/mappers.js';

const GA4_EVENT_PARAMETERS = [
  {
    type: 'list',
    key: 'eventParameters',
    list: [
      {
        type: 'map',
        key: 'parameter',
        map: [
          { type: 'template', key: 'name', value: 'section' },
          { type: 'template', key: 'value', value: '{{DataLayer - section}}' },
        ],
      },
    ],
  },
];

describe('gtmParameterSchema', () => {
  it('sigue aceptando el shape plano de siempre', () => {
    expect(gtmParameterSchema.parse({ type: 'template', key: 'tagId', value: 'G-EXAMPLE000' })).toEqual({
      type: 'template',
      key: 'tagId',
      value: 'G-EXAMPLE000',
    });
  });

  it('acepta list/map anidados (eventParameters de un tag de GA4)', () => {
    const parsed = gtmParameterSchema.parse(GA4_EVENT_PARAMETERS[0]);
    expect(JSON.stringify(parsed)).toContain('{{DataLayer - section}}');
  });

  it('no rompe el contrato de tagConfigSchema con parámetros anidados', () => {
    const parsed = tagConfigSchema.parse({
      name: 'GA4 - Custom - Global',
      type: 'gaawe',
      parameter: [
        { type: 'template', key: 'eventName', value: '{{DataLayer - event_name}}' },
        ...GA4_EVENT_PARAMETERS,
      ],
    });
    expect(JSON.stringify(parsed)).toContain('{{DataLayer - event_name}}');
    expect(JSON.stringify(parsed)).toContain('eventParameters');
  });
});

describe('tagConfigToPayload con parámetros anidados', () => {
  it('preserva la estructura y solo normaliza el html de nivel superior', () => {
    const payload = tagConfigToPayload({
      name: 'GA4 - Custom - Global',
      type: 'gaawe',
      parameter: GA4_EVENT_PARAMETERS as never,
    });
    expect(JSON.stringify(payload.parameter)).toContain('{{DataLayer - section}}');
    expect(payload.parameter?.[0].type).toBe('list');
  });
});
