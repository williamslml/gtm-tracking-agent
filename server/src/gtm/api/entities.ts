/**
 * Entidades de un workspace: tags, triggers y variables (incluidas las
 * integradas). Listado, lectura, alta, edición y borrado.
 */
import type { tagmanager_v2 } from 'googleapis';
import { wrapGtmError } from '../../lib/errors.js';
import type { GtmPropertyRecord } from '../gtm-client.js';
import { completeListenerTrigger } from '../native-triggers.js';
import { workspacePath, listAllPages } from './paths.js';

type Api = tagmanager_v2.Tagmanager;

// --- Tags ---

export async function listTags(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$Tag[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.tags.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.tag, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listTags(${property.alias})`);
  }
}

export async function getTag(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  tagId: string
): Promise<tagmanager_v2.Schema$Tag> {
  try {
    const { data } = await api.accounts.containers.workspaces.tags.get({
      path: `${workspacePath(property, workspaceId)}/tags/${tagId}`,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getTag(${property.alias})`);
  }
}

export async function createTag(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  requestBody: tagmanager_v2.Schema$Tag
): Promise<tagmanager_v2.Schema$Tag> {
  try {
    const { data } = await api.accounts.containers.workspaces.tags.create({
      parent: workspacePath(property, workspaceId),
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `createTag(${property.alias})`);
  }
}

export async function updateTag(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  tagId: string,
  requestBody: tagmanager_v2.Schema$Tag
): Promise<tagmanager_v2.Schema$Tag> {
  try {
    const { data } = await api.accounts.containers.workspaces.tags.update({
      path: `${workspacePath(property, workspaceId)}/tags/${tagId}`,
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `updateTag(${property.alias})`);
  }
}

export async function deleteTag(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  tagId: string
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.tags.delete({
      path: `${workspacePath(property, workspaceId)}/tags/${tagId}`,
    });
  } catch (error) {
    throw wrapGtmError(error, `deleteTag(${property.alias})`);
  }
}

// --- Triggers ---

export async function listTriggers(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$Trigger[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.triggers.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.trigger, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listTriggers(${property.alias})`);
  }
}

export async function getTrigger(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  triggerId: string
): Promise<tagmanager_v2.Schema$Trigger> {
  try {
    const { data } = await api.accounts.containers.workspaces.triggers.get({
      path: `${workspacePath(property, workspaceId)}/triggers/${triggerId}`,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getTrigger(${property.alias})`);
  }
}

export async function createTrigger(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  requestBody: tagmanager_v2.Schema$Trigger
): Promise<tagmanager_v2.Schema$Trigger> {
  try {
    const { data } = await api.accounts.containers.workspaces.triggers.create({
      parent: workspacePath(property, workspaceId),
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `createTrigger(${property.alias})`);
  }
}

export async function updateTrigger(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  triggerId: string,
  trigger: tagmanager_v2.Schema$Trigger
): Promise<tagmanager_v2.Schema$Trigger> {
  const requestBody = completeListenerTrigger(trigger);
  try {
    const { data } = await api.accounts.containers.workspaces.triggers.update({
      path: `${workspacePath(property, workspaceId)}/triggers/${triggerId}`,
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `updateTrigger(${property.alias})`);
  }
}

export async function deleteTrigger(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  triggerId: string
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.triggers.delete({
      path: `${workspacePath(property, workspaceId)}/triggers/${triggerId}`,
    });
  } catch (error) {
    throw wrapGtmError(error, `deleteTrigger(${property.alias})`);
  }
}

// --- Variables ---

export async function listVariables(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$Variable[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.variables.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.variable, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listVariables(${property.alias})`);
  }
}

export async function listBuiltInVariables(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<tagmanager_v2.Schema$BuiltInVariable[]> {
  try {
    return await listAllPages(async (pageToken) => {
      const { data } = await api.accounts.containers.workspaces.built_in_variables.list({
        parent: workspacePath(property, workspaceId),
        pageToken,
      });
      return [data.builtInVariable, data.nextPageToken];
    });
  } catch (error) {
    throw wrapGtmError(error, `listBuiltInVariables(${property.alias})`);
  }
}

/**
 * Habilita variables integradas en el workspace (`built_in_variables.create`,
 * con `type` repetido). Quien llama ya filtró las que estaban habilitadas.
 */
export async function createBuiltInVariables(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  types: string[]
): Promise<tagmanager_v2.Schema$BuiltInVariable[]> {
  try {
    const { data } = await api.accounts.containers.workspaces.built_in_variables.create({
      parent: workspacePath(property, workspaceId),
      type: types,
    });
    return data.builtInVariable ?? [];
  } catch (error) {
    throw wrapGtmError(error, `createBuiltInVariables(${property.alias})`);
  }
}

export async function getVariable(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  variableId: string
): Promise<tagmanager_v2.Schema$Variable> {
  try {
    const { data } = await api.accounts.containers.workspaces.variables.get({
      path: `${workspacePath(property, workspaceId)}/variables/${variableId}`,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `getVariable(${property.alias})`);
  }
}

export async function createVariable(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  requestBody: tagmanager_v2.Schema$Variable
): Promise<tagmanager_v2.Schema$Variable> {
  try {
    const { data } = await api.accounts.containers.workspaces.variables.create({
      parent: workspacePath(property, workspaceId),
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `createVariable(${property.alias})`);
  }
}

export async function updateVariable(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  variableId: string,
  requestBody: tagmanager_v2.Schema$Variable
): Promise<tagmanager_v2.Schema$Variable> {
  try {
    const { data } = await api.accounts.containers.workspaces.variables.update({
      path: `${workspacePath(property, workspaceId)}/variables/${variableId}`,
      requestBody,
    });
    return data;
  } catch (error) {
    throw wrapGtmError(error, `updateVariable(${property.alias})`);
  }
}

/** Deja la entidad como en la última versión. Si estaba borrada, la recupera; `fingerprint` es la que informa GTM. */
export async function revertEntity(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  type: 'tag' | 'trigger' | 'variable',
  id: string,
  fingerprint: string | undefined
): Promise<void> {
  const workspaces = api.accounts.containers.workspaces;
  const request = { path: `${workspacePath(property, workspaceId)}/${type}s/${id}`, fingerprint };
  try {
    if (type === 'tag') await workspaces.tags.revert(request);
    else if (type === 'trigger') await workspaces.triggers.revert(request);
    else await workspaces.variables.revert(request);
  } catch (error) {
    throw wrapGtmError(error, `revertEntity(${property.alias})`);
  }
}

export async function deleteVariable(
  api: Api,
  property: GtmPropertyRecord,
  workspaceId: string,
  variableId: string
): Promise<void> {
  try {
    await api.accounts.containers.workspaces.variables.delete({
      path: `${workspacePath(property, workspaceId)}/variables/${variableId}`,
    });
  } catch (error) {
    throw wrapGtmError(error, `deleteVariable(${property.alias})`);
  }
}
