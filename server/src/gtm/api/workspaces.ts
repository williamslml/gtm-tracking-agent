/**
 * Workspaces de un contenedor: listado, creación y concurrencia (estado, sincronización y resolución de
 * conflictos).
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError, wrapGtmError } from '../../lib/errors.js';
import type { GtmPropertyRecord } from '../gtm-client.js';
import { containerPath, workspacePath, listAllPages } from './paths.js';

export async function listWorkspaces(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord
): Promise<tagmanager_v2.Schema$Workspace[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.list({ parent: containerPath(property), pageToken });
      return [data.workspace, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listWorkspaces(${property.alias})`);
  }
}

export async function getOrCreateDefaultWorkspace(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord
): Promise<string> {
  const existing = pickDefaultWorkspaceId(await listWorkspaces(api, property));
  if (existing) return existing;
  return createWorkspace(api, property, 'Default Workspace');
}

/** Workspace dedicado solo a instalar el SDK. Puede existir en algunos contenedores y no es el de trabajo. */
const TRACKING_SDK_WORKSPACE_NAME = 'Instalación del SDK';

/**
 * Workspace de trabajo por defecto: "Default Workspace" o, si lo renombraron,
 * el primero que no sea el dedicado al SDK.
 */
export function pickDefaultWorkspaceId(workspaces: tagmanager_v2.Schema$Workspace[]): string | undefined {
  const usable = workspaces.filter(
    (w) => w.name !== TRACKING_SDK_WORKSPACE_NAME && w.name !== `[Agent] ${TRACKING_SDK_WORKSPACE_NAME}`
  );
  return (usable.find((w) => w.name === 'Default Workspace') ?? usable[0])?.workspaceId ?? undefined;
}

export async function createWorkspace(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  name: string
): Promise<string> {
  try {
    const { data } = await api.accounts.containers.workspaces.create({
      parent: containerPath(property),
      requestBody: { name },
    });
    if (!data.workspaceId) {
      throw new AppError(
        'GTM_API_ERROR',
        `Google Tag Manager no confirmó el workspace "${name}" en "${property.alias}". Repite el pedido.`
      );
    }
    return data.workspaceId;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw wrapGtmError(error, `createWorkspace(${property.alias})`);
  }
}

export async function deleteWorkspace(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.delete({ path: workspacePath(property, workspaceId) });
  } catch (error) {
    throw wrapGtmError(error, `deleteWorkspace(${property.alias})`);
  }
}

export async function getWorkspaceStatus(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$GetWorkspaceStatusResponse> {
  try {
    const { data } = await api.accounts.containers.workspaces.getStatus({
      path: workspacePath(property, workspaceId),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getWorkspaceStatus(${property.alias})`);
  }
}

export async function syncWorkspace(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$SyncWorkspaceResponse> {
  try {
    const { data } = await api.accounts.containers.workspaces.sync({
      path: workspacePath(property, workspaceId),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `syncWorkspace(${property.alias})`);
  }
}

export async function resolveConflict(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string,
  entity: tagmanager_v2.Schema$Entity
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.resolve_conflict({
      path: workspacePath(property, workspaceId),
      requestBody: entity,
    });
  } catch (error) {
    throw wrapGtmError(error, `resolveConflict(${property.alias})`);
  }
}
