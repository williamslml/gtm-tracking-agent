/** gtm_organize_folder: mueve tags, triggers y variables a una carpeta del workspace y la crea si falta. */
import { AGENT_FOLDER_NAME, isManagedEntity, stripAgentPrefix } from '../../gtm/attribution.js';
import { getGtmClient, getProperty } from '../../gtm/client.js';
import type { EntityType } from '../../gtm/types.js';
import { AppError } from '../../lib/errors.js';

export interface FolderElement {
  type: EntityType;
  id: string;
}

export interface OrganizeResult {
  folder: { folderId: string; name: string };
  created: boolean;
  moved: Array<FolderElement & { name: string }>;
}

const MAX_NAME = 100;
const listed = (items: string[]) =>
  items.slice(0, 10).join(', ') + (items.length > 10 ? ` y ${items.length - 10} más` : '');

export async function organizeFolder(
  propertyAlias: string,
  workspaceId: string,
  folderName: string,
  elements: readonly FolderElement[]
): Promise<OrganizeResult> {
  const requested = folderName.trim();
  if (!requested || requested.length > MAX_NAME)
    throw new AppError('VALIDATION_ERROR', `El nombre de la carpeta lleva de 1 a ${MAX_NAME} caracteres.`);
  // La carpeta del plugin se reconoce por su nombre exacto, y lo que está en ella se toma como suyo.
  const isAgentFolder = requested.toLowerCase() === AGENT_FOLDER_NAME.toLowerCase();
  const name = isAgentFolder ? AGENT_FOLDER_NAME : requested;

  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  const names = {
    tag: new Map(tags.map((item) => [item.tagId ?? '', item.name ?? ''])),
    trigger: new Map(triggers.map((item) => [item.triggerId ?? '', item.name ?? ''])),
    variable: new Map(variables.map((item) => [item.variableId ?? '', item.name ?? ''])),
  };
  const unique = [...new Map(elements.map((item) => [`${item.type}:${item.id}`, item])).values()];
  const missing = unique.filter((item) => !names[item.type].has(item.id));
  if (missing.length > 0)
    throw new AppError(
      'VALIDATION_ERROR',
      `No se movió nada: no existen en el workspace ${listed(missing.map((item) => `${item.type} ${item.id}`))}. Búscalos de nuevo con gtm_list_workspace_elements.`
    );
  const moved = unique.map(({ type, id }) => ({ type, id, name: stripAgentPrefix(names[type].get(id)!) }));
  if (isAgentFolder) {
    const foreign = moved.filter((item) => !isManagedEntity(propertyAlias, item.type, item.id));
    if (foreign.length > 0)
      throw new AppError(
        'VALIDATION_ERROR',
        `No se movió nada: «${AGENT_FOLDER_NAME}» es la carpeta del plugin y solo admite lo que ya gestiona, no ${listed(foreign.map((item) => `«${item.name}»`))}. Usa otra carpeta.`
      );
  }

  const folders = await client.listFolders(property, workspaceId);
  let folder =
    folders.find((item) => item.name === name) ??
    (isAgentFolder ? undefined : folders.find((item) => item.name?.toLowerCase() === name.toLowerCase()));
  const created = !folder;
  folder ??= await client.createFolder(property, workspaceId, name);
  if (!folder.folderId)
    throw new AppError(
      'GTM_API_ERROR',
      'GTM no confirmó si creó la carpeta. Mira el workspace antes de volver a intentarlo.'
    );
  const idsOf = (type: EntityType) => {
    const ids = unique.filter((item) => item.type === type).map((item) => item.id);
    return ids.length > 0 ? ids : undefined;
  };
  await client.moveEntityToFolder(property, workspaceId, folder.folderId, {
    tagId: idsOf('tag'),
    triggerId: idsOf('trigger'),
    variableId: idsOf('variable'),
  });
  return { folder: { folderId: folder.folderId, name: folder.name ?? name }, created, moved };
}
