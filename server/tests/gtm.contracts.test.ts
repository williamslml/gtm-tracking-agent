/** Contratos de eventos entre contenedores. */
import { describe, expect, it } from 'vitest';
import { findConfirmedContractForItem, listEventContracts, recordEventContract } from '../src/gtm/contracts.js';
import { registerPendingItem } from '../src/gtm/pending-items.js';
import { readState } from '../src/store/state.js';

const contract = {
  eventName: 'recarga_click',
  emitterProperty: 'propiedadA',
  receiverProperty: 'propiedadB',
  parametersSchema: { monto: 'number', metodo_pago: 'string' },
  mechanism: 'dataLayer' as const,
};
const qaSpec = { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'recarga_click' };
const pending = (alias: string) =>
  registerPendingItem(alias, '1', { entityType: 'tag', entityId: '7', entityName: 'Recarga' }, qaSpec);

describe('recordEventContract', () => {
  it('guarda el contrato con el mecanismo y los parámetros', async () => {
    const { id } = await recordEventContract(contract);

    const row = readState().contracts.find((item) => item.id === id);
    expect(row).toEqual({ ...contract, id, emitterItemId: null, receiverItemId: null });
  });

  it('repetirlo actualiza el que ya existe, sin perder sus pruebas', async () => {
    const emitter = await pending('propiedadA');
    const { id } = await recordEventContract({ ...contract, emitterItemId: emitter.id });
    const again = await recordEventContract({ ...contract, parametersSchema: { monto: 'number' } });
    expect(again.id).toBe(id);
    expect(readState().contracts).toEqual([
      { ...contract, id, parametersSchema: { monto: 'number' }, emitterItemId: emitter.id, receiverItemId: null },
    ]);
    await recordEventContract({ ...contract, eventName: 'otro' });
    expect(readState().contracts).toHaveLength(2);
  });

  it('rechaza un pendiente que pertenece a otra propiedad, como emisor o como receptor, y no guarda nada', async () => {
    const emitter = await pending('propiedadA');
    const receiver = await pending('propiedadB');

    await expect(recordEventContract({ ...contract, emitterItemId: receiver.id })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(recordEventContract({ ...contract, receiverItemId: emitter.id })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(readState().contracts).toEqual([]);
  });

  it('con los dos pendientes, el contrato se encuentra desde cualquiera de ellos', async () => {
    const emitter = await pending('propiedadA');
    const receiver = await pending('propiedadB');
    const { id } = await recordEventContract({ ...contract, emitterItemId: emitter.id, receiverItemId: receiver.id });

    expect((await findConfirmedContractForItem(emitter.id))?.id).toBe(id);
    expect((await findConfirmedContractForItem(receiver.id))?.id).toBe(id);
  });

  it('corregir el evento y registrarlo otra vez conserva la prueba cruzada', async () => {
    const emitter = await pending('propiedadA');
    const receiver = await pending('propiedadB');
    const { id } = await recordEventContract({ ...contract, emitterItemId: emitter.id, receiverItemId: receiver.id });
    const corrected = await pending('propiedadB');
    expect((await findConfirmedContractForItem(corrected.id))?.id).toBe(id);
    expect(await findConfirmedContractForItem(receiver.id)).toBeNull();
    expect((await findConfirmedContractForItem(emitter.id))?.receiverItemId).toBe(corrected.id);
  });

  it('un contrato con un solo pendiente todavía no está confirmado', async () => {
    const emitter = await pending('propiedadA');
    await recordEventContract({ ...contract, emitterItemId: emitter.id });
    expect(await findConfirmedContractForItem(emitter.id)).toBeNull();
  });
});

describe('listEventContracts', () => {
  it('devuelve el contrato si la propiedad es la emisora o la receptora', async () => {
    await recordEventContract(contract);

    expect(await listEventContracts('propiedadA')).toHaveLength(1);
    expect(await listEventContracts('propiedadB')).toHaveLength(1);
    expect(await listEventContracts('propiedad-sin-relacion')).toHaveLength(0);
  });
});
