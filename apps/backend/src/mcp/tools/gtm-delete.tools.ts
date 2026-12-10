/**
 * Herramientas gtm_* de eliminación de entidades y de adopción de entidades creadas a mano.
 */
import { getGtmClientForCredential, getProperty, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { discardPendingItemsForEntity } from '../../gtm/pending-items.js';
import { resolveTriggerToHeadIds, resolveVariableToHeadIds } from '../../gtm/tag-context.js';
import { AGENT_NAME_PREFIX, deleteAgentEntity, ensureAgentFolder, recordAgentEntity, stripAgentPrefix, withAgentPrefix } from '../../gtm/attribution.js';
import type { EntityType, Tag, Variable } from '../../gtm/types.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';

const log = childLogger('mcp.gtm.tools');

// --- Eliminación ---
// Ninguna llama a gtm_register_pending_item: un borrado nunca necesita QA de
// navegador — va directo a Aprobación (ver Cambio 1).

export async function gtm_delete_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  await client.deleteTag(property, workspaceId, tagId);
  await deleteAgentEntity(propertyAlias, tagId);
  // Un item pendiente apunta a este tag: si el tag ya no existe, el item no se
  // puede probar ni aprobar, así que se descarta con él (ver pending-items.ts).
  const discarded = await discardPendingItemsForEntity(propertyAlias, tagId);
  if (discarded > 0) {
    log.info({ propertyAlias, tagId, discarded }, 'pending items descartados con el tag');
  }
}

/**
 * Eliminar un trigger es casi siempre "sacarlo de adentro del tag que lo
 * usa" (gtm_update_tag editando firingTriggerId) — la entidad de GTM recién
 * se borra si, después de eso, queda con 0 referencias. Si 1+ tags todavía
 * lo usan, falla cerrado sin borrar nada: el modelo tiene que sacar esa
 * referencia primero, en este u otro turno — nunca se hace limpieza en
 * cascada de forma automática.
 */
export async function gtm_delete_trigger(
  propertyAlias: string,
  workspaceId: string,
  triggerId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  await rejectIfReferenced(client, property, workspaceId, triggerId, 'trigger');
  await client.deleteTrigger(property, workspaceId, triggerId);
  await deleteAgentEntity(propertyAlias, triggerId);
}

/**
 * Mismo patrón que gtm_delete_trigger, para variables: se borran recién
 * si ningún tag las referencia via `{{nombre}}` en sus parámetros.
 */
export async function gtm_delete_variable(
  propertyAlias: string,
  workspaceId: string,
  variableId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  await rejectIfReferenced(client, property, workspaceId, variableId, 'variable');
  await client.deleteVariable(property, workspaceId, variableId);
  await deleteAgentEntity(propertyAlias, variableId);
}

/**
 * Chequeo de uso compartido por gtm_delete_trigger/gtm_delete_variable.
 * Reusa la misma lógica de resolución de referencias que ya resuelve los
 * contextos QA (src/gtm/tag-context.ts), sin reimplementar nada.
 */
async function rejectIfReferenced(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  entityId: string,
  entityType: 'trigger' | 'variable'
): Promise<void> {
  const [gtmTags, gtmVariables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  const tags: Tag[] = gtmTags.map((t) => ({
    entityType: 'tag',
    entityId: t.tagId ?? '',
    name: stripAgentPrefix(t.name ?? ''),
    raw: t,
  }));
  const variables: Variable[] = gtmVariables.map((v) => ({
    entityType: 'variable',
    entityId: v.variableId ?? '',
    name: stripAgentPrefix(v.name ?? ''),
    raw: v,
  }));

  const referringHeadIds =
    entityType === 'trigger'
      ? resolveTriggerToHeadIds(tags, entityId)
      : resolveVariableToHeadIds(tags, variables, entityId);

  if (referringHeadIds.length > 0) {
    const tagNames = referringHeadIds
      .map((id) => tags.find((t) => t.entityId === id)?.name ?? id)
      .join(', ');
    throw new AppError(
      'VALIDATION_ERROR',
      `no se puede eliminar: todavía ${entityType === 'trigger' ? 'lo' : 'la'} usa el tag "${tagNames}"`
    );
  }
}

// --- Atribución ---

/**
 * Adopta una entidad preexistente: renombra
 * con el prefijo `[Agent]` si todavía no lo tiene, la mueve a la carpeta
 * `AGENT_FOLDER_NAME`, y recién ahí la registra en `agent_managed_entities`.
 * Antes esta función solo hacía el registro — el rename/mover a carpeta
 * quedaban sin implementar pese a estar documentados (PLAN carpeta GTM Tracking Agent +
 * Sincronizar, Cambio 0). El rename queda como cualquier otro cambio de
 * `name`: aparece en el diff de Aprobación como "modificado", pero un
 * rename puro nunca necesita QA (regla de CHAT_SYSTEM_PROMPT).
 */
export async function gtm_adopt_entity(
  propertyAlias: string,
  workspaceId: string,
  entityType: EntityType,
  entityId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);

  if (entityType === 'tag') {
    const current = await client.getTag(property, workspaceId, entityId);
    if (!current.name?.startsWith(AGENT_NAME_PREFIX)) {
      await client.updateTag(property, workspaceId, entityId, { ...current, name: withAgentPrefix(current.name ?? '') });
    }
    await ensureAgentFolder(client, property, workspaceId, { tagId: [entityId] });
  } else if (entityType === 'trigger') {
    const current = await client.getTrigger(property, workspaceId, entityId);
    if (!current.name?.startsWith(AGENT_NAME_PREFIX)) {
      await client.updateTrigger(property, workspaceId, entityId, {
        ...current,
        name: withAgentPrefix(current.name ?? ''),
      });
    }
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [entityId] });
  } else {
    const current = await client.getVariable(property, workspaceId, entityId);
    if (!current.name?.startsWith(AGENT_NAME_PREFIX)) {
      await client.updateVariable(property, workspaceId, entityId, {
        ...current,
        name: withAgentPrefix(current.name ?? ''),
      });
    }
    await ensureAgentFolder(client, property, workspaceId, { variableId: [entityId] });
  }

  await recordAgentEntity(propertyAlias, entityType, entityId);
}
