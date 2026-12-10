/**
 * "Knowledge" — vocabulario GLOBAL de la organización (ver el comentario de
 * `knowledge_events`/`knowledge_parameters` en db/schema.ts): hasta
 * `MAX_KNOWLEDGE_EVENTS` eventos y `MAX_KNOWLEDGE_PARAMETERS` parámetros,
 * cada uno con nombre + descripción de cuándo/cómo usarlo. El chat
 * (`ai/chat.ts`, `buildSystemPrompt`) lo inyecta entero en el system prompt
 * junto con la `description` de cada propiedad activa — nunca una tool MCP
 * que el modelo pueda usar para escribir acá, es contenido de gobierno
 * deliberado por un humano (`requireOrgAdmin`, ver knowledge-routes.ts).
 */
import { randomUUID } from 'node:crypto';
import { and, asc, count, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { knowledgeEventParameters, knowledgeEvents, knowledgeParameters } from '../db/schema.js';
import { AppError } from '../lib/errors.js';

// Topes EXACTOS al tamaño del seed (ver
// gtm/knowledge-seed.ts: 55 eventos, 32 parámetros), sembrado completo en
// cada organización nueva — pedido explícito: apenas se crea la
// organización, el tope ya está lleno. Sin margen a propósito: para agregar
// un evento/parámetro nuevo hay que borrar antes uno `protectionLevel:
// 'custom'` (los únicos borrables) — nunca hay espacio "reservado" de más.
export const MAX_KNOWLEDGE_EVENTS = 55;
export const MAX_KNOWLEDGE_PARAMETERS = 32;

// Nunca tipos de programación (string/number/boolean) — el usuario final no
// es developer, esto describe cómo lo espera la plataforma de tracking
// (GA4/GTM), no el tipo de JS. Ver el comentario de `type` en db/schema.ts.
export type ParameterType = 'text' | 'number' | 'currency' | 'date' | 'product_list';

// Ver el comentario de `protection_level` en db/schema.ts (knowledgeEvents).
export type KnowledgeEventProtectionLevel = 'ecommerce' | 'standard' | 'custom';

export interface KnowledgeEntry {
  id: string;
  name: string;
  description: string;
}

export interface KnowledgeEventSummary extends KnowledgeEntry {
  protectionLevel: KnowledgeEventProtectionLevel;
}

// Exclusivo de parámetros — los eventos no tienen "tipo". `protectedForEcommerce`
// es derivado (nunca una columna propia, ver knowledge_parameters en
// db/schema.ts): true si el parámetro es OBLIGATORIO (isOptional: false, ver
// knowledge_event_parameters) en al menos un evento `protectionLevel:
// 'ecommerce'` — nunca una lista de nombres fija, sale de la opcionalidad
// real sembrada por defecto (ver gtm/knowledge-seed.ts). Ahí `updateKnowledgeParameter`/
// `deleteKnowledgeParameter` quedan completamente bloqueados (solo lectura,
// ni el nombre, ni la descripción, ni el tipo se pueden tocar).
export interface KnowledgeParameterEntry extends KnowledgeEntry {
  type: ParameterType | null;
  protectedForEcommerce: boolean;
}

// Embebido dentro de cada evento (`KnowledgeEventEntry.parameters`) — agrega
// `isOptional`, propio de ESE par evento-parámetro (nunca del parámetro en
// general: ej. `value` es opcional en generate_lead pero no en purchase).
export interface KnowledgeEventParameterEntry extends KnowledgeParameterEntry {
  isOptional: boolean;
}

// Cada evento lleva embebido el subconjunto de `parameters` (vocabulario
// GLOBAL) que le corresponde — pedido explícito: "un evento elige cuáles
// parámetros globales lleva", nunca parámetros propios sin compartir. Ver
// knowledge_event_parameters en db/schema.ts.
export interface KnowledgeEventEntry extends KnowledgeEventSummary {
  parameters: KnowledgeEventParameterEntry[];
}

export interface Knowledge {
  events: KnowledgeEventEntry[];
  // Lista plana COMPLETA (no solo la asociada a algún evento) — el picker
  // del frontend la necesita entera para poder asociar/desasociar, y el
  // chat la sigue necesitando para reusar un parámetro en un evento nuevo
  // que todavía no tiene ninguno asociado.
  parameters: KnowledgeParameterEntry[];
}

function toEventEntry(row: {
  id: string;
  name: string;
  description: string;
  protectionLevel: KnowledgeEventProtectionLevel;
}): KnowledgeEventSummary {
  return { id: row.id, name: row.name, description: row.description, protectionLevel: row.protectionLevel };
}

function toParameterEntry(
  row: { id: string; name: string; description: string; type: ParameterType | null },
  protectedForEcommerce: boolean
): KnowledgeParameterEntry {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    type: row.type ?? null,
    protectedForEcommerce,
  };
}

export async function listKnowledge(organizationId: string): Promise<Knowledge> {
  const [events, parameterRows, links] = await Promise.all([
    db
      .select()
      .from(knowledgeEvents)
      .where(eq(knowledgeEvents.organizationId, organizationId))
      .orderBy(asc(knowledgeEvents.createdAt)),
    db
      .select()
      .from(knowledgeParameters)
      .where(eq(knowledgeParameters.organizationId, organizationId))
      .orderBy(asc(knowledgeParameters.createdAt)),
    db
      .select({
        eventId: knowledgeEventParameters.eventId,
        parameterId: knowledgeEventParameters.parameterId,
        isOptional: knowledgeEventParameters.isOptional,
      })
      .from(knowledgeEventParameters)
      .where(eq(knowledgeEventParameters.organizationId, organizationId)),
  ]);

  const protectionLevelByEventId = new Map(events.map((e) => [e.id, e.protectionLevel]));
  const linksByEvent = new Map<string, Array<{ parameterId: string; isOptional: boolean }>>();
  const protectedParameterIds = new Set<string>();
  for (const link of links) {
    const existing = linksByEvent.get(link.eventId);
    if (existing) existing.push(link);
    else linksByEvent.set(link.eventId, [link]);
    // Protegido = obligatorio (no opcional) en al menos un evento ecommerce.
    if (protectionLevelByEventId.get(link.eventId) === 'ecommerce' && !link.isOptional) {
      protectedParameterIds.add(link.parameterId);
    }
  }

  const parameters = parameterRows.map((row) => toParameterEntry(row, protectedParameterIds.has(row.id)));
  const parametersById = new Map(parameters.map((p) => [p.id, p]));

  return {
    events: events.map((row) => ({
      ...toEventEntry(row),
      parameters: (linksByEvent.get(row.id) ?? [])
        .map((link) => {
          const parameter = parametersById.get(link.parameterId);
          return parameter ? { ...parameter, isOptional: link.isOptional } : undefined;
        })
        .filter((entry): entry is KnowledgeEventParameterEntry => entry !== undefined),
    })),
    parameters,
  };
}

async function assertUnderCap(
  table: typeof knowledgeEvents | typeof knowledgeParameters,
  organizationId: string,
  max: number,
  label: string
): Promise<void> {
  const [row] = await db
    .select({ total: count() })
    .from(table)
    .where(eq(table.organizationId, organizationId));
  if ((row?.total ?? 0) >= max) {
    throw new AppError('VALIDATION_ERROR', `Ya se llegó al máximo de ${max} ${label} para esta organización.`);
  }
}

// Comparación case-insensitive — "purchase" y "Purchase" cuentan como el
// mismo evento, para evitar duplicados que solo difieren en mayúsculas
// (mismo criterio que la unicidad de username, ver ARCHITECTURE.md 13.1).
// `excludeId` deja pasar la fila que se está editando contra sí misma.
async function assertNoDuplicateName(
  table: typeof knowledgeEvents | typeof knowledgeParameters,
  organizationId: string,
  name: string,
  excludeId: string | undefined,
  label: string
): Promise<void> {
  const rows = await db
    .select({ id: table.id, name: table.name })
    .from(table)
    .where(eq(table.organizationId, organizationId));
  const normalized = name.trim().toLowerCase();
  const duplicate = rows.find((row) => row.id !== excludeId && row.name.trim().toLowerCase() === normalized);
  if (duplicate) {
    throw new AppError('VALIDATION_ERROR', `Ya existe un ${label} llamado "${name.trim()}".`);
  }
}

async function getKnowledgeEventOrThrow(organizationId: string, id: string) {
  const [row] = await db
    .select()
    .from(knowledgeEvents)
    .where(and(eq(knowledgeEvents.id, id), eq(knowledgeEvents.organizationId, organizationId)));
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `El evento "${id}" ya no existe en Knowledge. Actualiza la página.`);
  }
  return row;
}

// Cubre update Y las asociaciones (addEventParameter/removeEventParameter/
// setEventParameterOptional): un evento 'ecommerce' es el formato estándar
// de GA4 con sus parámetros obligatorios fijos — nada de eso se toca, ni el
// nombre/descripción ni qué parámetros lleva ni cuáles son opcionales.
// 'standard'/'custom' pueden editarse libremente.
function assertEventEditable(event: { protectionLevel: KnowledgeEventProtectionLevel }): void {
  if (event.protectionLevel === 'ecommerce') {
    throw new AppError('VALIDATION_ERROR', 'Este evento es parte del estándar de ecommerce y no se puede editar.');
  }
}

// Solo 'custom' se puede borrar — 'ecommerce' Y 'standard' quedan fijos
// (pedido explícito: los estándar de GA4 se pueden editar pero no borrar).
function assertEventDeletable(event: { protectionLevel: KnowledgeEventProtectionLevel }): void {
  if (event.protectionLevel !== 'custom') {
    throw new AppError('VALIDATION_ERROR', 'Este evento es parte del estándar de la organización y no se puede borrar.');
  }
}

/**
 * true si el parámetro es OBLIGATORIO (no opcional) en al menos un evento
 * 'ecommerce' — la única fuente de esto es `isOptional` de la asociación,
 * sembrada por defecto (ver gtm/knowledge-seed.ts), nunca una lista de nombres fija acá.
 * Ahí el parámetro queda completamente de solo lectura: ni se renombra, ni
 * se edita la descripción/tipo, ni se borra — mismo criterio que un evento
 * 'ecommerce' (que a su vez no permite editar sus asociaciones, ver
 * assertEventEditable, así que esta protección tampoco se puede esquivar
 * marcándolo opcional desde afuera). Un parámetro que solo aparece opcional
 * en eventos ecommerce, o que solo lo usan eventos 'standard'/'custom', no
 * tiene ninguna restricción.
 */
async function isProtectedForEcommerce(organizationId: string, parameterId: string): Promise<boolean> {
  const [row] = await db
    .select({ eventId: knowledgeEventParameters.eventId })
    .from(knowledgeEventParameters)
    .innerJoin(knowledgeEvents, eq(knowledgeEventParameters.eventId, knowledgeEvents.id))
    .where(
      and(
        eq(knowledgeEventParameters.organizationId, organizationId),
        eq(knowledgeEventParameters.parameterId, parameterId),
        eq(knowledgeEventParameters.isOptional, false),
        eq(knowledgeEvents.protectionLevel, 'ecommerce')
      )
    );
  return row !== undefined;
}

export async function createKnowledgeEvent(
  organizationId: string,
  input: { name: string; description: string },
  protectionLevel: KnowledgeEventProtectionLevel = 'custom'
): Promise<KnowledgeEventSummary> {
  await assertNoDuplicateName(knowledgeEvents, organizationId, input.name, undefined, 'evento');
  await assertUnderCap(knowledgeEvents, organizationId, MAX_KNOWLEDGE_EVENTS, 'eventos');
  const now = new Date();
  const [row] = await db
    .insert(knowledgeEvents)
    .values({
      id: randomUUID(),
      organizationId,
      name: input.name,
      description: input.description,
      protectionLevel,
      createdAt: now,
    })
    .returning();
  return toEventEntry(row!);
}

export async function updateKnowledgeEvent(
  organizationId: string,
  id: string,
  input: { name: string; description: string }
): Promise<KnowledgeEventSummary> {
  const event = await getKnowledgeEventOrThrow(organizationId, id);
  assertEventEditable(event);
  await assertNoDuplicateName(knowledgeEvents, organizationId, input.name, id, 'evento');
  // `organizationId` DENTRO del WHERE, nunca un chequeo posterior a la
  // mutación — mismo motivo que `consumeElementPick` (browser/element-picks.ts):
  // filtrar solo por `id` mutaría una fila de OTRA organización antes de
  // notar el desajuste.
  const [row] = await db
    .update(knowledgeEvents)
    .set({ name: input.name, description: input.description })
    .where(and(eq(knowledgeEvents.id, id), eq(knowledgeEvents.organizationId, organizationId)))
    .returning();
  return toEventEntry(row!);
}

export async function deleteKnowledgeEvent(organizationId: string, id: string): Promise<void> {
  const event = await getKnowledgeEventOrThrow(organizationId, id);
  assertEventDeletable(event);
  await db.delete(knowledgeEvents).where(and(eq(knowledgeEvents.id, id), eq(knowledgeEvents.organizationId, organizationId)));
}

export async function createKnowledgeParameter(
  organizationId: string,
  input: { name: string; description: string; type?: ParameterType | null }
): Promise<KnowledgeParameterEntry> {
  await assertNoDuplicateName(knowledgeParameters, organizationId, input.name, undefined, 'parámetro');
  await assertUnderCap(knowledgeParameters, organizationId, MAX_KNOWLEDGE_PARAMETERS, 'parámetros');
  const now = new Date();
  const [row] = await db
    .insert(knowledgeParameters)
    .values({
      id: randomUUID(),
      organizationId,
      name: input.name,
      description: input.description,
      type: input.type ?? null,
      createdAt: now,
    })
    .returning();
  return toParameterEntry(row!, false); // recién creado, todavía sin ninguna asociación
}

export async function updateKnowledgeParameter(
  organizationId: string,
  id: string,
  input: { name: string; description: string; type?: ParameterType | null }
): Promise<KnowledgeParameterEntry> {
  const [current] = await db
    .select()
    .from(knowledgeParameters)
    .where(and(eq(knowledgeParameters.id, id), eq(knowledgeParameters.organizationId, organizationId)));
  if (!current) {
    throw new AppError('VALIDATION_ERROR', `El parámetro "${id}" ya no existe en Knowledge. Actualiza la página.`);
  }
  if (await isProtectedForEcommerce(organizationId, id)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Este parámetro es obligatorio para un evento estándar de ecommerce y no se puede editar.'
    );
  }
  await assertNoDuplicateName(knowledgeParameters, organizationId, input.name, id, 'parámetro');
  const [row] = await db
    .update(knowledgeParameters)
    .set({ name: input.name, description: input.description, type: input.type ?? null })
    .where(and(eq(knowledgeParameters.id, id), eq(knowledgeParameters.organizationId, organizationId)))
    .returning();
  return toParameterEntry(row!, false);
}

export async function deleteKnowledgeParameter(organizationId: string, id: string): Promise<void> {
  if (await isProtectedForEcommerce(organizationId, id)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Este parámetro es obligatorio para un evento estándar de ecommerce y no se puede borrar.'
    );
  }
  const [row] = await db
    .delete(knowledgeParameters)
    .where(and(eq(knowledgeParameters.id, id), eq(knowledgeParameters.organizationId, organizationId)))
    .returning();
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `El parámetro "${id}" ya no existe en Knowledge. Actualiza la página.`);
  }
}

async function assertBelongsToOrg(
  table: typeof knowledgeEvents | typeof knowledgeParameters,
  id: string,
  organizationId: string,
  label: string
): Promise<void> {
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, id), eq(table.organizationId, organizationId)));
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `${label} desconocido: "${id}"`);
  }
}

/** Asocia un parámetro GLOBAL a un evento — idempotente ante un doble click (la PK compuesta ya evita duplicados; un doble click no cambia `isOptional` de una asociación ya existente, para eso está `setEventParameterOptional`). */
export async function addEventParameter(
  organizationId: string,
  eventId: string,
  parameterId: string,
  isOptional = false
): Promise<void> {
  const event = await getKnowledgeEventOrThrow(organizationId, eventId);
  assertEventEditable(event);
  await assertBelongsToOrg(knowledgeParameters, parameterId, organizationId, 'Parámetro de Knowledge');
  await db
    .insert(knowledgeEventParameters)
    .values({ organizationId, eventId, parameterId, isOptional })
    .onConflictDoNothing();
}

/** Cambia si un parámetro ya asociado es opcional para ESE evento, sin desasociar/reasociar. */
export async function setEventParameterOptional(
  organizationId: string,
  eventId: string,
  parameterId: string,
  isOptional: boolean
): Promise<void> {
  const event = await getKnowledgeEventOrThrow(organizationId, eventId);
  assertEventEditable(event);
  await db
    .update(knowledgeEventParameters)
    .set({ isOptional })
    .where(
      and(
        eq(knowledgeEventParameters.organizationId, organizationId),
        eq(knowledgeEventParameters.eventId, eventId),
        eq(knowledgeEventParameters.parameterId, parameterId)
      )
    );
}

/** Desasocia un parámetro de un evento — nunca borra el parámetro en sí, solo la relación. */
export async function removeEventParameter(
  organizationId: string,
  eventId: string,
  parameterId: string
): Promise<void> {
  const event = await getKnowledgeEventOrThrow(organizationId, eventId);
  assertEventEditable(event);
  await db
    .delete(knowledgeEventParameters)
    .where(
      and(
        eq(knowledgeEventParameters.organizationId, organizationId),
        eq(knowledgeEventParameters.eventId, eventId),
        eq(knowledgeEventParameters.parameterId, parameterId)
      )
    );
}
