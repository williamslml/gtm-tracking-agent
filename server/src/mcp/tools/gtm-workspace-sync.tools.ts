/** Herramientas gtm_* de concurrencia entre workspaces: estado, sincronización y resolución de conflictos. */
import { getGtmClient, getProperty } from '../../gtm/client.js';
import { gtmMergeEntityToConflictRef } from '../../gtm/mappers.js';
import type { ConflictEntity, EntityType } from '../../gtm/types.js';
import { AppError } from '../../lib/errors.js';
import type { tagmanager_v2 } from 'googleapis';

// --- Concurrencia entre workspaces ---
//
// Flujo obligatorio antes de cualquier gtm_create_version:
//   gtm_get_workspace_status → si inSync, continuar.
//   Si no: gtm_sync_workspace → si sin conflictos, continuar.
//   Si con conflictos: gtm_resolve_conflict() por cada uno, con el lado que elija la persona.
//
// La API de GTM no expone un flag "inSync": aquí significa "sin conflictos pendientes" (mergeConflict
// vacío), la única condición que bloquea crear una versión.

export function toConflictEntities(mergeConflicts: tagmanager_v2.Schema$MergeConflict[] | undefined): ConflictEntity[] {
  const conflicts: ConflictEntity[] = [];
  for (const conflict of mergeConflicts ?? []) {
    const ref =
      gtmMergeEntityToConflictRef(conflict.entityInWorkspace) ??
      gtmMergeEntityToConflictRef(conflict.entityInBaseVersion);
    if (ref) conflicts.push(ref);
  }
  return conflicts;
}

export async function gtm_get_workspace_status(
  propertyAlias: string,
  workspaceId: string
): Promise<{ inSync: boolean; conflicts: ConflictEntity[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const status = await client.getWorkspaceStatus(property, workspaceId);
  const conflicts = toConflictEntities(status.mergeConflict);
  return { inSync: conflicts.length === 0, conflicts };
}

export async function gtm_sync_workspace(
  propertyAlias: string,
  workspaceId: string
): Promise<{ synced: boolean; remainingConflicts: ConflictEntity[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const result = await client.syncWorkspace(property, workspaceId);
  const remainingConflicts = toConflictEntities(result.mergeConflict);
  if (result.syncStatus?.syncError && remainingConflicts.length === 0)
    throw new AppError('GTM_API_ERROR', 'GTM no pudo sincronizar el workspace. Inténtalo nuevamente en un momento.');
  return { synced: remainingConflicts.length === 0, remainingConflicts };
}

/**
 * La API de GTM no toma un "conflictId" separado — resuelve el conflicto
 * que corresponda a la entidad que se le manda como cuerpo. Por eso acá se
 * vuelve a pedir el estado del workspace para encontrar, entre los
 * conflictos vigentes, el que corresponde a `entityId`.
 */
export async function gtm_resolve_conflict(
  propertyAlias: string,
  workspaceId: string,
  entityType: EntityType,
  entityId: string,
  favor: 'workspace' | 'latest'
): Promise<void> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const status = await client.getWorkspaceStatus(property, workspaceId);

  const conflict = (status.mergeConflict ?? []).find((c) => {
    const ref = gtmMergeEntityToConflictRef(c.entityInWorkspace) ?? gtmMergeEntityToConflictRef(c.entityInBaseVersion);
    // GTM repite el mismo número en un tag, un trigger y una variable.
    return ref !== null && ref.entityType === entityType && ref.entityId === entityId;
  });
  if (!conflict) {
    throw new AppError(
      'GTM_NOT_FOUND',
      `No hay un conflicto pendiente para la entidad "${entityId}" en el workspace "${workspaceId}"`
    );
  }

  const chosenEntity = favor === 'workspace' ? conflict.entityInWorkspace : conflict.entityInBaseVersion;
  if (!chosenEntity) {
    throw new AppError(
      'GTM_CONFLICT',
      `El conflicto de la entidad "${entityId}" no tiene datos del lado "${favor}", probablemente porque se eliminó ahí. Necesita resolución manual.`
    );
  }

  await client.resolveConflict(property, workspaceId, chosenEntity);
}
