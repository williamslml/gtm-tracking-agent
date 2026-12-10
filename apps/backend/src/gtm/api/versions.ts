/**
 * Environments y versiones del contenedor (QA vía Preview real y publicación,
 * ver ARCHITECTURE.md secciones 7, 8.4 y 17). `GtmClient` delega aquí.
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
  // Reintento ante "Workspace is already submitted": GTM devuelve ese error
  // cuando otra creación de versión está en curso sobre la MISMA workspace
  // (dos ciclos de QA en paralelo — el panel, el chat y el worker de Inngest
  // pueden disparar a la vez). Es transitorio: al completarse la otra, la
  // workspace vuelve a aceptar. Con un envío HUMANO real (workspace enviada a
  // revisión y sin resolver) los 3 intentos fallan igual y el error se
  // propaga tal cual, que es lo correcto.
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
      const { data } = await api.accounts.containers.version_headers.list({ parent: containerPath(property), pageToken });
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

/**
 * Publica una versión. Solo es efectiva con el `api` de la credencial de
 * publicación (scope `tagmanager.publish`, `getPublishGtmClient()`); la
 * única vía de llegada es `GtmClient.publishVersion`, que se invoca solo
 * tras verificar un `approvalRecordId` server-side (SECURITY.md 0/4.3).
 */
export async function publishVersion(
  api: tagmanager_v2.Tagmanager,
  property: GtmPropertyRecord,
  containerVersionId: string
): Promise<tagmanager_v2.Schema$PublishContainerVersionResponse> {
  try {
    const { data } = await api.accounts.containers.versions.publish({
      path: versionPath(property, containerVersionId),
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `publishVersion(${property.alias})`);
  }
}
