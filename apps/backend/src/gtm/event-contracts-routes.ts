/**
 * Confirmación humana real de un contrato de evento cruzado entre dos
 * propiedades (ver ARCHITECTURE.md sección 12.2 y src/gtm/contracts.ts).
 * El modelo sigue "presentando" el contrato como texto en el chat — esta
 * ruta es la única forma de que quede efectivamente registrado, y solo la
 * dispara un clic humano desde el Panel de aprobación (`ui/components/
 * event-contract-dialog.tsx`), nunca una tool call. Antes de este archivo,
 * `recordEventContract()` no tenía NINGÚN caller en todo el código — el
 * comentario de cabecera de contracts.ts ya documentaba esta intención,
 * solo faltaba construir la ruta.
 */
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { pendingItems } from '../db/schema.js';
import { recordEventContract } from './contracts.js';
import { authorize } from '../lib/authorize.js';
import { AppError } from '../lib/errors.js';

const createEventContractBodySchema = z.object({
  eventName: z.string().min(1),
  emitterProperty: z.string().min(1),
  emitterItemId: z.string().min(1),
  receiverProperty: z.string().min(1),
  receiverItemId: z.string().min(1),
  parametersSchema: z.record(z.string(), z.unknown()),
  mechanism: z.enum(['dataLayer', 'postMessage', 'server_side']),
});

/** Confirma que un pending_item existe y pertenece de verdad a la propiedad declarada — nunca confiar en que el emitterProperty/receiverProperty del body coincida solo porque el cliente lo dice. */
async function assertItemBelongsToProperty(
  itemId: string,
  propertyAlias: string,
  label: 'emisora' | 'receptora'
): Promise<void> {
  const [item] = await db.select().from(pendingItems).where(eq(pendingItems.id, itemId));
  if (!item || item.propertyAlias !== propertyAlias) {
    throw new AppError('VALIDATION_ERROR', `El item ${label} no pertenece a la propiedad "${propertyAlias}"`);
  }
}

export function registerEventContractRoutes(app: FastifyInstance): void {
  app.post<{ Body: unknown }>('/api/event-contracts', async (request) => {
    const body = createEventContractBodySchema.parse(request.body);

    // approver+ sobre AMBAS propiedades — mismo nivel que ya exige "Aprobar
    // y publicar" en el mismo panel; declarar el contrato afecta el orden
    // de publicación sugerido para las dos.
    await authorize(request, body.emitterProperty, 'approver');
    await authorize(request, body.receiverProperty, 'approver');

    await assertItemBelongsToProperty(body.emitterItemId, body.emitterProperty, 'emisora');
    await assertItemBelongsToProperty(body.receiverItemId, body.receiverProperty, 'receptora');

    return recordEventContract(body);
  });
}
