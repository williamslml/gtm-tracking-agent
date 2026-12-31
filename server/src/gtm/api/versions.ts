/**
 * Environments (solo lectura) y versiones del contenedor. No publica. `GtmClient` delega aquí.
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError, wrapGtmError } from '../../lib/errors.js';
import type { GtmPropertyRecord } from '../gtm-client.js';
import { containerPath, versionPath, workspacePath, listAllPages } from './paths.js';

export async function listEnvironments(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord
): Promise<tagmanager_v2.Schema$Environment[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.environments.list({ parent: containerPath(property), pageToken });
      return [data.environment, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listEnvironments(${property.alias})`);
  }
}

export async function quickPreview(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$QuickPreviewResponse> {
  try {
    const { data } = await api.accounts.containers.workspaces.quick_preview({
      path: workspacePath(property, workspaceId),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `quickPreview(${property.alias})`);
  }
}

export async function createVersion(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  workspaceId: string,
  name: string
): Promise<tagmanager_v2.Schema$CreateContainerVersionResponse> {
  // Reintento ante "Workspace is already submitted": GTM devuelve ese error cuando otra creación de versión
  // está en curso sobre el MISMO workspace (dos ciclos de QA en paralelo). Es transitorio. Si una persona
  // envió el workspace a revisión y sigue sin resolver, los 3 intentos fallan y el error se propaga tal
  // cual, que es lo correcto.
  const attempts = 3;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const { data } = await api.accounts.containers.workspaces.create_version({
        path: workspacePath(property, workspaceId),
        requestBody: { name },
      });
      return data;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isConcurrentSubmission = /already submitted/i.test(message);
      if (!isConcurrentSubmission || attempt === attempts) {
        throw wrapGtmError(error, `createVersion(${property.alias})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
  // Inalcanzable: el bucle o devuelve o lanza.
  throw new AppError('GTM_API_ERROR', `createVersion(${property.alias}) no pudo completarse`);
}

export async function getVersion(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  containerVersionId: string
): Promise<tagmanager_v2.Schema$ContainerVersion> {
  try {
    const { data } = await api.accounts.containers.versions.get({
      path: versionPath(property, containerVersionId),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getVersion(${property.alias})`);
  }
}

export async function getLiveVersion(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord
): Promise<tagmanager_v2.Schema$ContainerVersion> {
  try {
    const { data } = await api.accounts.containers.versions.live({
      parent: containerPath(property),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getLiveVersion(${property.alias})`);
  }
}

export async function listVersions(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord
): Promise<tagmanager_v2.Schema$ContainerVersionHeader[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.version_headers.list({
        parent: containerPath(property),
        pageToken,
      });
      return [data.containerVersionHeader, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listVersions(${property.alias})`);
  }
}

export async function deleteVersion(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  containerVersionId: string
): Promise<void> {
  try {
    await api.accounts.containers.versions.delete({
      path: versionPath(property, containerVersionId),
    });
  } catch (error) {
    throw wrapGtmError(error, `deleteVersion(${property.alias})`);
  }
}
