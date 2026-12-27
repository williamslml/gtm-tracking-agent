/**
 * Sincronización con la carpeta del plugin en GTM: detecta lo que alguien creó o movió a mano a
 * `AGENT_FOLDER_NAME` y olvida lo que ya no existe en GTM. Solo mira DENTRO de esa carpeta, nunca toca lo
 * ajeno.
 *
 * No registra nada para QA. Adoptar lo que se descubre es una acción explícita aparte (`gtm_adopt_entity`).
 */
import { getGtmClient, getProperty, type GtmClient, type GtmPropertyRecord } from './client.js';
import { AGENT_FOLDER_NAME, deleteAgentEntity, listAgentManagedEntities, stripAgentPrefix } from './attribution.js';
import type { EntityType } from './types.js';

export interface DiscoveredEntity {
  entityType: EntityType;
  entityId: string;
  name: string;
}

interface WorkspaceEntities {
  tags: Array<{ id: string; name: string; parentFolderId?: string | null }>;
  triggers: Array<{ id: string; name: string; parentFolderId?: string | null }>;
  variables: Array<{ id: string; name: string; parentFolderId?: string | null }>;
}

async function listWorkspaceEntities(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<WorkspaceEntities> {
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  return {
    tags: tags.map((t) => ({ id: t.tagId ?? '', name: t.name ?? '', parentFolderId: t.parentFolderId })),
    triggers: triggers.map((t) => ({ id: t.triggerId ?? '', name: t.name ?? '', parentFolderId: t.parentFolderId })),
    variables: variables.map((v) => ({ id: v.variableId ?? '', name: v.name ?? '', parentFolderId: v.parentFolderId })),
  };
}

/**
 * Lo que está DENTRO de la carpeta del plugin en GTM y todavía no está registrado: candidatos a adoptar
 * con `gtm_adopt_entity`, nunca de forma automática. Sin carpeta devuelve `[]`; se crea la primera vez
 * que se crea o adopta algo.
 */
export async function findUnmanagedAgentEntities(
  propertyAlias: string,
  workspaceId: string
): Promise<DiscoveredEntity[]> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);

  const folders = await client.listFolders(property, workspaceId);
  const folder = folders.find((f) => f.name === AGENT_FOLDER_NAME);
  if (!folder?.folderId) return [];

  const [entities, managed] = await Promise.all([
    listWorkspaceEntities(client, property, workspaceId),
    listAgentManagedEntities(propertyAlias),
  ]);
  const managedIds = new Set(managed.map((m) => `${m.entityType}:${m.gtmEntityId}`));

  const discovered: DiscoveredEntity[] = [];
  const collect = (entityType: EntityType, rows: WorkspaceEntities['tags']) => {
    for (const row of rows) {
      if (row.parentFolderId === folder.folderId && row.id && !managedIds.has(`${entityType}:${row.id}`)) {
        discovered.push({ entityType, entityId: row.id, name: stripAgentPrefix(row.name) });
      }
    }
  };
  collect('tag', entities.tags);
  collect('trigger', entities.triggers);
  collect('variable', entities.variables);
  return discovered;
}

/**
 * Olvida las entidades registradas que ya no existen en GTM. No pide confirmación: corrige un registro
 * que no representa nada real, no borra en GTM. Devuelve cuántas olvidó.
 *
 * Una entidad sin publicar existe solo en su workspace: se busca en TODOS los del contenedor, porque
 * olvidarla la dejaría fuera del control de QA al publicar. Los ids se comparan por tipo (GTM los repite
 * entre tipos) y las plantillas instaladas no se tocan: no se listan aquí.
 */
export async function cleanupDeletedManagedEntities(
  propertyAlias: string,
  workspaceId: string
): Promise<number> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);

  const workspaceIds = new Set([workspaceId]);
  for (const workspace of await client.listWorkspaces(property)) {
    if (workspace.workspaceId) workspaceIds.add(workspace.workspaceId);
  }
  const [perWorkspace, managed] = await Promise.all([
    Promise.all([...workspaceIds].map((id) => listWorkspaceEntities(client, property, id))),
    listAgentManagedEntities(propertyAlias),
  ]);
  const liveKeys = new Set<string>();
  for (const entities of perWorkspace) {
    for (const t of entities.tags) liveKeys.add(`tag:${t.id}`);
    for (const t of entities.triggers) liveKeys.add(`trigger:${t.id}`);
    for (const v of entities.variables) liveKeys.add(`variable:${v.id}`);
  }

  let removedCount = 0;
  for (const row of managed) {
    if (!['tag', 'trigger', 'variable'].includes(row.entityType)) continue;
    if (!liveKeys.has(`${row.entityType}:${row.gtmEntityId}`)) {
      await deleteAgentEntity(propertyAlias, row.entityType, row.gtmEntityId);
      removedCount += 1;
    }
  }
  return removedCount;
}
