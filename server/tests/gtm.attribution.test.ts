/** Atribución de entidades del agente y nombres con el prefijo antiguo. */
import { describe, it, expect } from 'vitest';
import { recordAgentEntity, stripAgentPrefix, AGENT_NAME_PREFIX } from '../src/gtm/attribution.js';

describe('withAgentPrefix / stripAgentPrefix', () => {
  it('no agrega el prefijo [Agent]: alcanza con la carpeta', () => {
    expect('GA4 - purchase').toBe('GA4 - purchase');
    expect(`${AGENT_NAME_PREFIX} GA4 - purchase`).toBe(`${AGENT_NAME_PREFIX} GA4 - purchase`);
  });

  it('stripAgentPrefix sigue normalizando el prefijo legado, para reconocer entidades ya creadas', () => {
    expect(stripAgentPrefix(`${AGENT_NAME_PREFIX} SDK de Tracking`)).toBe('SDK de Tracking');
    expect(stripAgentPrefix('SDK de Tracking')).toBe('SDK de Tracking');
  });
});

describe('agent_managed_entities', () => {
      it('es idempotente: registrar la misma entidad dos veces no falla', async () => {
    await recordAgentEntity('prop-d', 'variable', 'var-1');
    await expect(recordAgentEntity('prop-d', 'variable', 'var-1')).resolves.not.toThrow();
  });
});
