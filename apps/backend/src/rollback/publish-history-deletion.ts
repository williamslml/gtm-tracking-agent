/**
 * Borrado real de una fila de `publish_history`, con plazo de 30 días
 * cancelable — mismo mecanismo ya probado para organizaciones
 * (`src/auth/organization-deletion.ts`) y propiedades desconectadas
 * (`src/gtm/property-cleanup.ts`), reabierto a propósito acá: la tabla
 * está documentada como de solo-inserción ("nunca se escribe a mano",
 * ver DATABASE.md), y este es el único hand-write sancionado sobre ella.
 *
 * Nunca se puede pedir el borrado de la fila VIGENTE (la más reciente por
 * `publishedAt` de esa propiedad) — fail-closed, ver `assertNotLiveEntry`.
 */
import { and, desc, eq, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { publishHistory } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('rollback.publish-history-deletion');

export const PUBLISH_HISTORY_DELETION_GRACE_DAYS = 30;

async function getEntry(propertyAlias: string, id: string) {
  const [entry] = await db
    .select()
    .from(publishHistory)
    .where(and(eq(publishHistory.id, id), eq(publishHistory.propertyAlias, propertyAlias)));
  if (!entry) {
    throw new AppError('VALIDATION_ERROR', `No se encontró la versión "${id}" en el historial de "${propertyAlias}". Actualiza la página.`);
  }
  return entry;
}

async function assertNotLiveEntry(propertyAlias: string, id: string): Promise<void> {
  const [live] = await db
    .select({ id: publishHistory.id })
    .from(publishHistory)
    .where(eq(publishHistory.propertyAlias, propertyAlias))
    .orderBy(desc(publishHistory.publishedAt))
    .limit(1);
  if (live?.id === id) {
    throw new AppError('VALIDATION_ERROR', 'No se puede eliminar la versión vigente del historial.');
  }
}

/** `daysUntilDeletion` con la misma fórmula que `getOrganizationDeletionStatus` (src/auth/organization-deletion.ts). */
export function daysUntilPublishHistoryDeletion(deletedAt: Date, now: Date = new Date()): number {
  const elapsedDays = (now.getTime() - deletedAt.getTime()) / (24 * 60 * 60 * 1000);
  return Math.max(0, Math.ceil(PUBLISH_HISTORY_DELETION_GRACE_DAYS - elapsedDays));
}

export async function requestPublishHistoryDeletion(
  propertyAlias: string,
  id: string
): Promise<{ deletedAt: Date; daysUntilDeletion: number }> {
  const entry = await getEntry(propertyAlias, id);
  await assertNotLiveEntry(propertyAlias, id);

  const deletedAt = entry.deletedAt ?? new Date();
  if (!entry.deletedAt) {
    await db.update(publishHistory).set({ deletedAt }).where(eq(publishHistory.id, id));
    log.info(
      { propertyAlias, id },
      `borrado de versión del historial pedido — se purga en ${PUBLISH_HISTORY_DELETION_GRACE_DAYS} días si no se cancela`
    );
  }
  return { deletedAt, daysUntilDeletion: daysUntilPublishHistoryDeletion(deletedAt) };
}

export async function cancelPublishHistoryDeletion(propertyAlias: string, id: string): Promise<void> {
  const entry = await getEntry(propertyAlias, id);
  if (!entry.deletedAt) {
    throw new AppError('VALIDATION_ERROR', `La versión "${id}" no tiene una eliminación pendiente.`);
  }
  await db.update(publishHistory).set({ deletedAt: null }).where(eq(publishHistory.id, id));
  log.info({ propertyAlias, id }, 'borrado de versión del historial cancelado');
}

/** Corre desde el cron diario (ver src/qa/inngest-functions.ts) — purga definitiva de lo vencido, nunca de lo que sigue dentro del plazo. */
export async function cleanupExpiredPublishHistoryDeletions(now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PUBLISH_HISTORY_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
  const expired = await db
    .select({ id: publishHistory.id })
    .from(publishHistory)
    .where(lt(publishHistory.deletedAt, cutoff));

  if (expired.length === 0) return [];
  const ids = expired.map((row) => row.id);
  for (const id of ids) {
    await db.delete(publishHistory).where(eq(publishHistory.id, id));
  }
  log.info(
    { ids },
    `${ids.length} versión(es) del historial con borrado pedido hace más de ${PUBLISH_HISTORY_DELETION_GRACE_DAYS} días, purgadas definitivamente`
  );
  return ids;
}
