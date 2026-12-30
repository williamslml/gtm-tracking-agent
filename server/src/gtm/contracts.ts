/** Contratos de eventos entre contenedores: quién emite, quién recibe y con qué parámetros. */
import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { readState, updateState, type EventContract } from '../store/state.js';

export type EventContractRow = EventContract;
export type EventContractInput = Omit<EventContract, 'id' | 'emitterItemId' | 'receiverItemId'> & {
  emitterItemId?: string;
  receiverItemId?: string;
};

export async function recordEventContract(input: EventContractInput): Promise<{ id: string }> {
  const id = randomUUID();
  updateState((state) => {
    for (const [itemId, alias] of [
      [input.emitterItemId, input.emitterProperty],
      [input.receiverItemId, input.receiverProperty],
    ] as const) {
      if (itemId && !state.pendingItems.some((item) => item.id === itemId && item.propertyAlias === alias)) {
        throw new AppError('VALIDATION_ERROR', `El pendiente "${itemId}" no pertenece a "${alias}".`);
      }
    }
    state.contracts.push({
      ...input,
      id,
      emitterItemId: input.emitterItemId ?? null,
      receiverItemId: input.receiverItemId ?? null,
    });
  });
  return { id };
}

export async function listEventContracts(propertyAlias: string): Promise<EventContractRow[]> {
  return readState().contracts.filter(
    (item) => item.emitterProperty === propertyAlias || item.receiverProperty === propertyAlias
  );
}

export async function findConfirmedContractForItem(pendingItemId: string): Promise<EventContractRow | null> {
  return (
    readState().contracts.find(
      (item) =>
        item.emitterItemId &&
        item.receiverItemId &&
        (item.emitterItemId === pendingItemId || item.receiverItemId === pendingItemId)
    ) ?? null
  );
}
