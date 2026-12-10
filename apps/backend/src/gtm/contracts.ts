/**
 * Contrato de evento entre dos propiedades GTM (multi-contenedor), ver
 * ARCHITECTURE.md sección 12.2. No es una herramienta MCP — API.md no
 * define una gtm_* para esto porque el contrato se confirma en el chat con
 * el humano antes de crear cualquier tag/trigger, no es una acción que el
 * modelo dispare por su cuenta. Este helper lo llama la capa de
 * orquestación (Fastify) una vez confirmado el contrato.
 */
import { randomUUID } from 'node:crypto';
import { and, or, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { eventContracts } from '../db/schema.js';

export interface EventContractRow {
  id: string;
  eventName: string;
  emitterProperty: string;
  emitterItemId: string | null;
  receiverProperty: string;
  receiverItemId: string | null;
  parametersSchema: unknown;
  mechanism: 'dataLayer' | 'postMessage' | 'server_side';
}

export interface EventContractInput {
  eventName: string;
  emitterProperty: string;
  emitterItemId?: string;
  receiverProperty: string;
  receiverItemId?: string;
  parametersSchema: Record<string, unknown>;
  mechanism: 'dataLayer' | 'postMessage' | 'server_side';
}

export async function recordEventContract(input: EventContractInput): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(eventContracts).values({
    id,
    eventName: input.eventName,
    emitterProperty: input.emitterProperty,
    emitterItemId: input.emitterItemId ?? null,
    receiverProperty: input.receiverProperty,
    receiverItemId: input.receiverItemId ?? null,
    parametersSchema: input.parametersSchema,
    mechanism: input.mechanism,
  });
  return { id };
}

/**
 * Para el Panel de aprobación (REQUIREMENTS.md "④"): "si hay más de una
 * propiedad involucrada... muestra el orden de publicación sugerido" — una
 * propiedad puede aparecer como emisora o receptora del contrato.
 */
export async function listEventContracts(propertyAlias: string) {
  return db
    .select()
    .from(eventContracts)
    .where(or(eq(eventContracts.emitterProperty, propertyAlias), eq(eventContracts.receiverProperty, propertyAlias)));
}

/**
 * Para el QA cruzado real entre 2 contenedores (ARCHITECTURE.md 12.3/12.5,
 * ver src/qa/run-qa-cycle.ts) — un pending item solo dispara el QA
 * combinado si el contrato está CONFIRMADO de los dos lados (ambos item ids
 * no nulos). Un contrato "planificado" a medias (todavía sin el item de un
 * lado) no alcanza — no hay con qué armar la sesión compartida.
 */
export async function findConfirmedContractForItem(pendingItemId: string): Promise<EventContractRow | null> {
  const [row] = await db
    .select()
    .from(eventContracts)
    .where(
      and(
        isNotNull(eventContracts.emitterItemId),
        isNotNull(eventContracts.receiverItemId),
        or(eq(eventContracts.emitterItemId, pendingItemId), eq(eventContracts.receiverItemId, pendingItemId))
      )
    );
  return (row as EventContractRow) ?? null;
}
