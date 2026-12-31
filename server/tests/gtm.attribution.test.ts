/** Atribución de entidades del agente y nombres con el prefijo antiguo. */
import { describe, it, expect } from 'vitest';
import {
  AGENT_NAME_PREFIX,
  listAgentManagedEntities,
  recordAgentEntity,
  stripAgentPrefix,
} from '../src/gtm/attribution.js';

describe('stripAgentPrefix', () => {
  it('stripAgentPrefix sigue normalizando el prefijo legado, para reconocer entidades ya creadas', () => {
    expect(stripAgentPrefix(`${AGENT_NAME_PREFIX} SDK de Tracking`)).toBe('SDK de Tracking');
    expect(stripAgentPrefix('SDK de Tracking')).toBe('SDK de Tracking');
  });
});

describe('agent_managed_entities', () => {
  it('registrar la misma entidad dos veces deja un solo registro, y otro tipo con el mismo ID es otra', async () => {
    await recordAgentEntity('prop-d', 'variable', 'var-1');
    await recordAgentEntity('prop-d', 'variable', 'var-1');
    await recordAgentEntity('prop-d', 'tag', 'var-1');
    expect(await listAgentManagedEntities('prop-d')).toEqual([
      { gtmEntityId: 'var-1', entityType: 'variable' },
      { gtmEntityId: 'var-1', entityType: 'tag' },
    ]);
  });
});
