/**
 * Plantillas (incluida la importación desde la galería) y carpetas de un
 * workspace.
 */
import type { tagmanager_v2 } from 'googleapis';
import { wrapGtmError } from '../../lib/errors.js';
import type { GtmPropertyRecord } from '../gtm-client.js';
import { workspacePath, listAllPages } from './paths.js';

type Api = tagmanager_v2.Tagmanager;

// --- Plantillas ---

export async function listTemplates(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$CustomTemplate[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.templates.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.template, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listTemplates(${property.alias})`);
  }
}

export async function getTemplate(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  templateId: string
): Promise<tagmanager_v2.Schema$CustomTemplate> {
  try {
    const { data } = await api.accounts.containers.workspaces.templates.get({
      path: `${workspacePath(property, workspaceId)}/templates/${templateId}`,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getTemplate(${property.alias})`);
  }
}

export async function importTemplateFromGallery(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  gallery: { owner: string; repository: string; sha?: string }
): Promise<tagmanager_v2.Schema$CustomTemplate> {
  try {
    const { data } = await api.accounts.containers.workspaces.templates.import_from_gallery({
      parent: workspacePath(property, workspaceId),
      galleryOwner: gallery.owner,
      galleryRepository: gallery.repository,
      gallerySha: gallery.sha,
      // Obligatorio para la API: equivale a aceptar los permisos en la web de GTM.
      acknowledgePermissions: true,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `importTemplateFromGallery(${property.alias})`);
  }
}

// --- Carpetas ---

export async function listFolders(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$Folder[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.folders.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.folder, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listFolders(${property.alias})`);
  }
}

export async function createFolder(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  name: string
): Promise<tagmanager_v2.Schema$Folder> {
  try {
    const { data } = await api.accounts.containers.workspaces.folders.create({
      parent: workspacePath(property, workspaceId),
      requestBody: { name },
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `createFolder(${property.alias})`);
  }
}

export async function moveEntityToFolder(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  folderId: string,
  entity: { tagId?: string[]; triggerId?: string[]; variableId?: string[] }
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.folders.move_entities_to_folder({
      path: `${workspacePath(property, workspaceId)}/folders/${folderId}`,
      tagId: entity.tagId,
      triggerId: entity.triggerId,
      variableId: entity.variableId,
    });
  } catch (error) {
    throw wrapGtmError(error, `moveEntityToFolder(${property.alias})`);
  }
}
