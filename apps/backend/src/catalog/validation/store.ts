/**
 * Acceso a las tablas de validación en vivo del Catálogo
 * (`property_validation_settings`, `catalog_event_validation_state`,
 * `catalog_event_validations`). Ver DATABASE.md.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, isNull, notInArray } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  catalogEventValidations,
  catalogEventValidationState,
  gtmProperties,
  propertyValidationSettings,
  publishedEventsCatalog,
} from '../../db/schema.js';
import type { EventHealthStatus as Ga4HealthStatus } from '../../ga4/evaluator.js';
import { DEFAULT_FREQUENCY_HOURS, type FrequencyHours } from './schedule.js';
import { correctionBaselineFor } from '../config-fingerprint.js';

export type ValidationStateRow = typeof catalogEventValidationState.$inferSelect;
export type ValidationResultRow = typeof catalogEventValidations.$inferSelect;
export type ValidationTrigger = ValidationResultRow['trigger'];
export type ValidationOutcome = ValidationResultRow['outcome'];
export type CatalogEventRow = typeof publishedEventsCatalog.$inferSelect;

/** Resultados que se guardan por evento. Los más viejos se borran. */
export const MAX_RESULTS_PER_EVENT = 50;

export async function getPropertyFrequency(propertyAlias: string): Promise<number> {
  const [row] = await db
    .select({ frequencyHours: propertyValidationSettings.frequencyHours })
    .from(propertyValidationSettings)
    .where(eq(propertyValidationSettings.propertyAlias, propertyAlias));
  return row?.frequencyHours ?? DEFAULT_FREQUENCY_HOURS;
}

export async function listPropertyFrequencies(propertyAliases: string[]): Promise<Map<string, number>> {
  if (propertyAliases.length === 0) return new Map();
  const rows = await db
    .select()
    .from(propertyValidationSettings)
    .where(inArray(propertyValidationSettings.propertyAlias, propertyAliases));
  return new Map(rows.map((row) => [row.propertyAlias, row.frequencyHours]));
}

export async function setPropertyFrequency(propertyAlias: string, frequencyHours: FrequencyHours, userId: string): Promise<void> {
  const now = new Date();
  await db
    .insert(propertyValidationSettings)
    .values({ propertyAlias, frequencyHours, updatedAt: now, updatedBy: userId })
    .onConflictDoUpdate({
      target: propertyValidationSettings.propertyAlias,
      set: { frequencyHours, updatedAt: now, updatedBy: userId },
    });
}

/** Filas activas del catálogo de la propiedad con esos ids. Las de otra propiedad o revertidas se descartan. */
export async function listActiveCatalogEvents(propertyAlias: string, ids?: string[]): Promise<CatalogEventRow[]> {
  const conditions = [eq(publishedEventsCatalog.propertyAlias, propertyAlias), eq(publishedEventsCatalog.status, 'active')];
  if (ids) {
    if (ids.length === 0) return [];
    conditions.push(inArray(publishedEventsCatalog.id, ids));
  }
  return db
    .select()
    .from(publishedEventsCatalog)
    .where(and(...conditions));
}

export async function getCatalogEvent(id: string): Promise<CatalogEventRow | null> {
  const [row] = await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.id, id));
  return row ?? null;
}

/**
 * Todas las filas activas del catálogo de propiedades conectadas (la
 * validación programada las recorre). Una propiedad desconectada no se valida.
 */
export async function listAllActiveCatalogEvents(): Promise<CatalogEventRow[]> {
  const rows = await db
    .select({ event: publishedEventsCatalog })
    .from(publishedEventsCatalog)
    .innerJoin(gtmProperties, eq(gtmProperties.alias, publishedEventsCatalog.propertyAlias))
    .where(and(eq(publishedEventsCatalog.status, 'active'), isNull(gtmProperties.disconnectedAt)));
  return rows.map((row) => row.event);
}

async function ensureStates(rows: Array<{ catalogEventId: string; propertyAlias: string }>): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(catalogEventValidationState).values(rows).onConflictDoNothing();
}

export async function listStates(catalogEventIds: string[]): Promise<Map<string, ValidationStateRow>> {
  if (catalogEventIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(catalogEventValidationState)
    .where(inArray(catalogEventValidationState.catalogEventId, catalogEventIds));
  return new Map(rows.map((row) => [row.catalogEventId, row]));
}

export async function getState(catalogEventId: string): Promise<ValidationStateRow | null> {
  return (await listStates([catalogEventId])).get(catalogEventId) ?? null;
}

export async function setEventFrequency(
  catalogEventId: string,
  propertyAlias: string,
  frequencyHours: FrequencyHours | null
): Promise<void> {
  await ensureStates([{ catalogEventId, propertyAlias }]);
  await db
    .update(catalogEventValidationState)
    .set({ frequencyHours })
    .where(eq(catalogEventValidationState.catalogEventId, catalogEventId));
}

export async function markQueued(events: Array<{ catalogEventId: string; propertyAlias: string }>, at: Date): Promise<void> {
  await ensureStates(events);
  if (events.length === 0) return;
  await db
    .update(catalogEventValidationState)
    .set({ queuedAt: at })
    .where(
      inArray(
        catalogEventValidationState.catalogEventId,
        events.map((event) => event.catalogEventId)
      )
    );
}

/** Al arrancar no hay nada en la cola en memoria: se limpian las marcas que quedaron de una sesión anterior. */
export async function clearStaleQueuedMarks(keep: string[] = []): Promise<void> {
  const condition =
    keep.length > 0
      ? and(isNotNull(catalogEventValidationState.queuedAt), notInArray(catalogEventValidationState.catalogEventId, keep))
      : isNotNull(catalogEventValidationState.queuedAt);
  await db.update(catalogEventValidationState).set({ queuedAt: null }).where(condition);
}

export interface RecordResultInput {
  catalogEventId: string;
  propertyAlias: string;
  trigger: ValidationTrigger;
  requestedBy: string | null;
  startedAt: Date;
  finishedAt: Date;
  outcome: ValidationOutcome;
  reason: string;
  checkedVia: ValidationResultRow['checkedVia'];
  evidence: unknown;
  possibleFalseAlarm: boolean;
}

/**
 * Guarda el resultado y actualiza el estado vigente del evento. Devuelve el
 * estado ANTERIOR (para saber si es el primer fallo de una racha) y el nuevo.
 */
export async function recordResult(
  input: RecordResultInput
): Promise<{ resultId: string; previous: ValidationStateRow | null; current: ValidationStateRow }> {
  await ensureStates([{ catalogEventId: input.catalogEventId, propertyAlias: input.propertyAlias }]);
  const previous = await getState(input.catalogEventId);
  const resultId = randomUUID();
  await db.insert(catalogEventValidations).values({ id: resultId, ...input, evidence: input.evidence ?? null });

  const conclusive = input.outcome !== 'unavailable';
  const failingSince =
    input.outcome === 'failed' ? (previous?.failingSince ?? input.finishedAt) : input.outcome === 'passed' ? null : (previous?.failingSince ?? null);
  await db
    .update(catalogEventValidationState)
    .set({
      lastAttemptAt: input.finishedAt,
      lastResultId: resultId,
      queuedAt: null,
      ...(conclusive
        ? {
            lastOutcome: input.outcome as 'passed' | 'failed',
            lastValidatedAt: input.finishedAt,
            failingSince,
            ...(input.outcome === 'passed' ? { failureNotifiedAt: null } : {}),
          }
        : {}),
    })
    .where(eq(catalogEventValidationState.catalogEventId, input.catalogEventId));

  await pruneOldResults(input.catalogEventId);
  const current = (await getState(input.catalogEventId))!;
  return { resultId, previous, current };
}

async function pruneOldResults(catalogEventId: string): Promise<void> {
  const rows = await db
    .select({ id: catalogEventValidations.id })
    .from(catalogEventValidations)
    .where(eq(catalogEventValidations.catalogEventId, catalogEventId))
    .orderBy(desc(catalogEventValidations.finishedAt), desc(catalogEventValidations.startedAt));
  // Son a lo sumo 51 filas por evento: se recorta en memoria.
  const excess = rows.slice(MAX_RESULTS_PER_EVENT);
  if (excess.length === 0) return;
  await db.delete(catalogEventValidations).where(
    inArray(
      catalogEventValidations.id,
      excess.map((row) => row.id)
    )
  );
}

export async function markFailureNotified(catalogEventId: string, at: Date): Promise<void> {
  await db
    .update(catalogEventValidationState)
    .set({ failureNotifiedAt: at })
    .where(eq(catalogEventValidationState.catalogEventId, catalogEventId));
}

export async function listResults(catalogEventId: string, limit = 20): Promise<ValidationResultRow[]> {
  return db
    .select()
    .from(catalogEventValidations)
    .where(eq(catalogEventValidations.catalogEventId, catalogEventId))
    .orderBy(desc(catalogEventValidations.finishedAt))
    .limit(limit);
}

export async function getResults(resultIds: string[]): Promise<Map<string, ValidationResultRow>> {
  if (resultIds.length === 0) return new Map();
  const rows = await db.select().from(catalogEventValidations).where(inArray(catalogEventValidations.id, resultIds));
  return new Map(rows.map((row) => [row.id, row]));
}

/** Abre la corrección guardando la huella vigente de cada evento como línea base. */
export async function startCorrection(events: CatalogEventRow[], userId: string, at: Date): Promise<void> {
  await ensureStates(events.map((event) => ({ catalogEventId: event.id, propertyAlias: event.propertyAlias })));
  for (const event of events) {
    await db
      .update(catalogEventValidationState)
      .set({ correctionStartedAt: at, correctionStartedBy: userId, correctionBaseline: correctionBaselineFor(event) })
      .where(eq(catalogEventValidationState.catalogEventId, event.id));
  }
}

export async function clearCorrection(catalogEventId: string): Promise<void> {
  await db
    .update(catalogEventValidationState)
    .set({ correctionStartedAt: null, correctionStartedBy: null, correctionBaseline: null })
    .where(eq(catalogEventValidationState.catalogEventId, catalogEventId));
}

/**
 * Guarda el último estado del Monitoreo de GA4 para cada evento publicado de
 * la propiedad. Devuelve los ids de los eventos con una caída NUEVA (antes no
 * había caída vigente), que son los que merecen una validación inmediata.
 */
export async function recordGa4Statuses(
  propertyAlias: string,
  statusByEventName: Map<string, Ga4HealthStatus>,
  at: Date
): Promise<CatalogEventRow[]> {
  const events = (await listActiveCatalogEvents(propertyAlias)).filter((event) => statusByEventName.has(event.eventName));
  if (events.length === 0) return [];
  await ensureStates(events.map((event) => ({ catalogEventId: event.id, propertyAlias })));
  const states = await listStates(events.map((event) => event.id));
  const newDrops: CatalogEventRow[] = [];
  for (const event of events) {
    const status = statusByEventName.get(event.eventName)!;
    const isDrop = status === 'degradado' || status === 'caido';
    const previous = states.get(event.id);
    const dropDetectedAt = isDrop ? (previous?.ga4DropDetectedAt ?? at) : null;
    if (isDrop && !previous?.ga4DropDetectedAt) newDrops.push(event);
    await db
      .update(catalogEventValidationState)
      .set({ ga4Status: status, ga4StatusAt: at, ga4DropDetectedAt: dropDetectedAt })
      .where(eq(catalogEventValidationState.catalogEventId, event.id));
  }
  return newDrops;
}
