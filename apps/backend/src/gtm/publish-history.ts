/**
 * Historial de versiones publicadas, incluye rollbacks — ver DATABASE.md,
 * tabla `publish_history`. Se escribe únicamente como efecto secundario de
 * gtm_publish_version/gtm_rollback_to_version, nunca a mano.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { publishHistory } from '../db/schema.js';
import { AppError } from '../lib/errors.js';

/** Versiones que esta propiedad publicó alguna vez (publicaciones y rollbacks). */
export async function listPublishedVersionIds(propertyAlias: string): Promise<Set<string>> {
  const rows = await db
    .select({ containerVersionId: publishHistory.containerVersionId })
    .from(publishHistory)
    .where(eq(publishHistory.propertyAlias, propertyAlias));
  return new Set(rows.map((row) => row.containerVersionId));
}

/** Rollback solo a versiones que esta propiedad ya publicó. Falla cerrado. */
export async function assertRollbackTargetInHistory(propertyAlias: string, targetVersionId: string): Promise<void> {
  const [row] = await db
    .select({ id: publishHistory.id })
    .from(publishHistory)
    .where(and(eq(publishHistory.propertyAlias, propertyAlias), eq(publishHistory.containerVersionId, targetVersionId)))
    .limit(1);
  if (!row) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La versión "${targetVersionId}" no está en el historial de publicaciones de "${propertyAlias}": no se puede revertir a ella.`
    );
  }
}

export async function recordPublishHistory(input: {
  propertyAlias: string;
  containerVersionId: string;
  approvedBy: string;
  isRollback: boolean;
  rolledBackFromVersionId?: string | null;
}): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(publishHistory).values({
    id,
    propertyAlias: input.propertyAlias,
    containerVersionId: input.containerVersionId,
    publishedAt: new Date(),
    approvedBy: input.approvedBy,
    isRollback: input.isRollback,
    rolledBackFromVersionId: input.rolledBackFromVersionId ?? null,
  });
  return { id };
}
