/** Parámetros de GTM en las herramientas: admiten listas y mapas anidados, como los de un evento de GA4. */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

import { gtmParameterSchema, tagConfigSchema } from '../src/mcp/schemas.js';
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

  it('acepta los ejemplos de la guía de plataformas', () => {
    const guide = readFileSync(new URL('../../plugin/skills/tracking/references/platforms.md', import.meta.url), 'utf8');
    const examples = [...guide.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1]!) as unknown);
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) expect(gtmParameterSchema.parse(example)).toEqual(example);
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
