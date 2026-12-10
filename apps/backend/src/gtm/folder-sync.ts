/**
 * Sincronización con la carpeta del agente en GTM (PLAN carpeta GTM Tracking Agent +
 * Sincronizar): detecta qué hay en `AGENT_FOLDER_NAME` que la web app
 * todavía no gestiona (alguien lo creó/movió a mano en la consola de GTM),
 * y limpia el registro de lo que ya no existe en GTM (borrado a mano fuera
 * de la app). Solo mira DENTRO de esa carpeta — nunca toca tags/triggers/
 * variables ajenos al agente, aunque estén en el mismo contenedor.
 *
 * No registra nada para QA ni toca `agent_managed_entities` más allá de
 * las 2 operaciones ya existentes que reusa (`deleteAgentEntity` acá,
 * `recordAgentEntity` vía `gtm_adopt_entity` para lo que se descubre —
 * la adopción en sí es una acción explícita separada, nunca automática).
 */
import { getGtmClientForCredential, getProperty, type GtmClient, type GtmPropertyRecord } from './client.js';
import { AGENT_FOLDER_NAME, deleteAgentEntity, listAgentManagedEntities, stripAgentPrefix } from './attribution.js';
import type { ResolvedGtmCredential } from './credentials.js';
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
 * Lo que está DENTRO de la carpeta del agente en GTM pero todavía no está
 * en `agent_managed_entities` — candidatos a "traer a la web app"
 * (`gtm_adopt_entity`, disparado por fila desde el diálogo de Sincronizar,
 * nunca automático). Si la carpeta no existe todavía, no hay nada que
 * descubrir (`[]`) — se crea sola la primera vez que se crea o adopta algo.
 */
export async function findUnmanagedAgentEntities(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<DiscoveredEntity[]> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);

  const folders = await client.listFolders(property, workspaceId);
  const folder = folders.find((f) => f.name === AGENT_FOLDER_NAME);
  if (!folder?.folderId) return [];

  const [entities, managed] = await Promise.all([
    listWorkspaceEntities(client, property, workspaceId),
    listAgentManagedEntities(propertyAlias),
  ]);
  const managedIds = new Set(managed.map((m) => m.gtmEntityId));

  const discovered: DiscoveredEntity[] = [];
  const collect = (entityType: EntityType, rows: WorkspaceEntities['tags']) => {
    for (const row of rows) {
      if (row.parentFolderId === folder.folderId && row.id && !managedIds.has(row.id)) {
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
 * Filas de `agent_managed_entities` cuya entidad de GTM ya no existe
 * (borrada a mano fuera de la app) — se limpian solas, sin confirmación
 * humana: es corregir un registro que ya no representa nada real, no una
 * acción destructiva sobre GTM. Devuelve cuántas se limpiaron.
 *
 * Una entidad sin publicar existe solo en su workspace: se busca en TODOS los
 * del contenedor, porque borrar su fila la dejaría fuera del control de QA al
 * publicar. Los ids se comparan por tipo (GTM los repite entre tipos) y las
 * plantillas instaladas no se tocan: no se listan acá.
 */
export async function cleanupDeletedManagedEntities(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<number> {
  const client = getGtmClientForCredential(credential);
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
      await deleteAgentEntity(propertyAlias, row.gtmEntityId);
      removedCount += 1;
    }
  }
  return removedCount;
}
