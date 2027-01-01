/** Rechazos de cambios pendientes, con una nota opcional. No autoriza ni ejecuta ninguna llamada a GTM. */
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { readLiveVersion } from '../catalog/published.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { AppError } from '../lib/errors.js';
import { readState, updateState } from '../store/state.js';
import { listChanges } from './changes.js';
import { readWorkspace } from './workspace-snapshot.js';

export async function recordRejection(input: {
  propertyAlias: string;
  workspaceId: string;
  rejectedBy: string;
  note?: string;
}): Promise<void> {
  updateState((state) => {
    state.rejections.push({ ...input, rejectedAt: new Date().toISOString(), note: input.note ?? null });
  });
}

/** Entidades del workspace con cambios por publicar. La clave lleva el tipo porque GTM repite ids entre tipos. */
async function changedEntityKeys(propertyAlias: string, workspaceId: string): Promise<Set<string>> {
  const property = await getProperty(propertyAlias);
  const [live, workspace] = await Promise.all([
    readLiveVersion(propertyAlias).catch((error: unknown) => {
      throw new AppError(
        'GTM_API_ERROR',
        'No se pudo leer la versión publicada, así que no se marcó ningún rechazo. Inténtalo nuevamente en un momento.',
        { cause: error }
      );
    }),
    readWorkspace(getGtmClient(), property, workspaceId),
  ]);
  const content = {
    tag: workspace.tags,
    trigger: workspace.triggers,
    variable: workspace.variables,
    customTemplate: workspace.templates,
  };
  const keys = new Set(listChanges(live, content).map((item) => `${item.type}:${item.id}`));
  // Un tag igual a lo publicado también cambia si cambió su trigger, una variable o su plantilla.
  for (const { tagId } of workspace.tags)
    if (!live || testedFingerprint(live, tagId!) !== testedFingerprint(content, tagId!)) keys.add(`tag:${tagId}`);
  return keys;
}

/**
 * Marca como rechazados los items marcados por la persona, aunque ya hayan
 * pasado el QA. Con `'all'` se rechaza lo que está por publicarse: lo ya
 * publicado sin cambios no se toca, porque un rechazo lo pausaría.
 */
export async function markPendingItemsRejected(input: {
  propertyAlias: string;
  workspaceId: string;
  itemIds: readonly string[] | 'all';
  note?: string;
}): Promise<void> {
  let ids = input.itemIds === 'all' ? [] : input.itemIds;
  if (input.itemIds === 'all') {
    const rows = readState().pendingItems.filter(
      (row) => row.propertyAlias === input.propertyAlias && row.workspaceId === input.workspaceId
    );
    if (rows.length === 0) return;
    // Un item sin QA aprobado nunca llega a publicarse activo, así que se marca sin consultar GTM.
    const approved = rows.filter((row) => row.qaStatus === 'approved');
    const changed =
      approved.length > 0 ? await changedEntityKeys(input.propertyAlias, input.workspaceId) : new Set<string>();
    ids = rows
      .filter((row) => row.qaStatus !== 'approved' || changed.has(`${row.entityType}:${row.entityId}`))
      .map((row) => row.id);
  }
  if (ids.length === 0) return;
  const selected = new Set(ids);
  updateState((state) => {
    for (const row of state.pendingItems) {
      if (row.propertyAlias !== input.propertyAlias || row.workspaceId !== input.workspaceId || !selected.has(row.id))
        continue;
      row.rejectedAt = new Date().toISOString();
      row.rejectedNote = input.note ?? null;
    }
  });
}
