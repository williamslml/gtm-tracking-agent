/**
 * Reutilización de entidades
 * existentes por nombre. Regla central: nunca adivinar ante ambigüedad.
 */
import { describe, it, expect } from 'vitest';
import { matchEntitiesByName } from '../src/mcp/tools/gtm.tools.js';
import type { Entity } from '../src/gtm/types.js';

function tag(id: string, name: string): Entity {
  return { entityType: 'tag', entityId: id, name, raw: {} };
}

describe('matchEntitiesByName', () => {
  it('encuentra una coincidencia exacta ignorando mayúsculas y el prefijo [Agent]', () => {
    const entities = [tag('1', '[Agent] GA4 - purchase'), tag('2', '[Agent] GA4 - lead')];

    const result = matchEntitiesByName(entities, 'ga4 - purchase');

    expect(result.exactMatch?.entityId).toBe('1');
    expect(result.similarMatches).toHaveLength(0);
  });

  it('no elige nada si hay más de una coincidencia exacta (nombres duplicados)', () => {
    const entities = [tag('1', 'GA4 - purchase'), tag('2', 'GA4 - purchase')];

    const result = matchEntitiesByName(entities, 'GA4 - purchase');

    expect(result.exactMatch).toBeNull();
    expect(result.similarMatches.map((e) => e.entityId).sort()).toEqual(['1', '2']);
  });

  it('reporta coincidencias parecidas pero no exactas', () => {
    const entities = [tag('1', 'GA4 - purchase click')];

    const result = matchEntitiesByName(entities, 'GA4 - purchase');

    expect(result.exactMatch).toBeNull();
    expect(result.similarMatches).toHaveLength(1);
  });

  it('devuelve todo vacío cuando no hay nada parecido', () => {
    const entities = [tag('1', 'Totalmente distinto')];

    const result = matchEntitiesByName(entities, 'GA4 - purchase');

    expect(result.exactMatch).toBeNull();
    expect(result.similarMatches).toHaveLength(0);
  });
});
