/**
 * "Rechazar/pedir ajustes" del Panel de aprobación (REQUIREMENTS.md "④").
 * Deliberadamente separada de `approval_records` — ver el comentario en
 * src/db/schema.ts y src/approval/store.ts. No autoriza ni ejecuta ninguna
 * llamada real a GTM, es solo bitácora de que alguien miró el diff y pidió
 * cambios, con una nota opcional.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pendingItems, rejections } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { computeWorkspaceDiff } from './diff.js';
import { sameConfiguration } from './entity-compare.js';

export type Rejection = typeof rejections.$inferSelect;

export async function recordRejection(input: {
  propertyAlias: string;
  workspaceId: string;
  rejectedBy: string;
  note?: string;
}): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(rejections).values({
    id,
    propertyAlias: input.propertyAlias,
    workspaceId: input.workspaceId,
    rejectedBy: input.rejectedBy,
    rejectedAt: new Date(),
    note: input.note ?? null,
  });
  return { id };
}

export async function listRejections(propertyAlias: string): Promise<Rejection[]> {
  return db
    .select()
    .from(rejections)
    .where(eq(rejections.propertyAlias, propertyAlias))
    .orderBy(desc(rejections.rejectedAt));
}

/**
 * Entidades del workspace con cambios por publicar, que son las que muestra el
 * panel de Aprobación. La clave lleva el tipo porque GTM repite ids entre tipos.
 */
async function changedEntityKeys(propertyAlias: string, workspaceId: string): Promise<Set<string>> {
  const diff = await computeWorkspaceDiff(propertyAlias, workspaceId);
  if (diff.liveStatus === 'unavailable') {
    throw new AppError(
      'GTM_API_ERROR',
      'No se pudo leer la versión publicada, así que no se marcó ningún rechazo. Inténtalo nuevamente en un momento.'
    );
  }
  const changed = new Set<string>();
  for (const [type, list] of [['tag', 'tags'], ['trigger', 'triggers'], ['variable', 'variables']] as const) {
    const published = new Map(diff.live[list].map((entity) => [entity.entityId, entity.raw]));
    for (const entity of diff.workspace[list]) {
      const before = published.get(entity.entityId);
      if (before === undefined || !sameConfiguration(before, entity.raw)) changed.add(`${type}:${entity.entityId}`);
    }
  }
  return changed;
}

/**
 * Marca como rechazados los items marcados por la persona, aunque ya hayan
 * pasado el QA. Sin selección se rechaza lo que está por publicarse: lo ya
 * publicado sin cambios no se toca, porque un rechazo lo pausaría.
 */
export async function markPendingItemsRejected(input: {
  propertyAlias: string;
  workspaceId: string;
  itemIds?: string[];
  note?: string;
}): Promise<void> {
  const scope = and(eq(pendingItems.propertyAlias, input.propertyAlias), eq(pendingItems.workspaceId, input.workspaceId));
  let ids = input.itemIds ?? [];
  if (ids.length === 0) {
    const rows = await db.select().from(pendingItems).where(scope);
    if (rows.length === 0) return;
    // Un item sin QA aprobado nunca llega a publicarse activo, así que se marca sin consultar GTM.
    const approved = rows.filter((row) => row.qaStatus === 'approved');
    const changed = approved.length > 0 ? await changedEntityKeys(input.propertyAlias, input.workspaceId) : new Set<string>();
    ids = rows.filter((row) => row.qaStatus !== 'approved' || changed.has(`${row.entityType}:${row.entityId}`)).map((row) => row.id);
  }
  if (ids.length === 0) return;
  await db
    .update(pendingItems)
    .set({ rejectedAt: new Date(), rejectedNote: input.note ?? null })
    .where(and(scope, inArray(pendingItems.id, ids)));
}
