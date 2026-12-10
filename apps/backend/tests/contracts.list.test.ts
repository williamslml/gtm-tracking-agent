/**
 * listEventContracts — usada por el Panel de aprobación (REQUIREMENTS.md
 * "④") para propiedades con contrato de evento (multi-contenedor). El resto
 * de contracts.ts ya se prueba en tests/contracts.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { listEventContracts, recordEventContract } from '../src/gtm/contracts.js';

describe('listEventContracts', () => {
  it('devuelve el contrato si la propiedad es la emisora o la receptora', async () => {
    const emitter = `propiedad-a-${Math.random()}`;
    const receiver = `propiedad-b-${Math.random()}`;
    await recordEventContract({
      eventName: 'recarga_click',
      emitterProperty: emitter,
      receiverProperty: receiver,
      parametersSchema: { monto: 'number' },
      mechanism: 'dataLayer',
    });

    expect(await listEventContracts(emitter)).toHaveLength(1);
    expect(await listEventContracts(receiver)).toHaveLength(1);
    expect(await listEventContracts('propiedad-sin-relacion')).toHaveLength(0);
  });
});
