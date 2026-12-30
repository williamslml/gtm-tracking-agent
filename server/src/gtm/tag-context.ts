/**
 * Contexto completo del tag. El tag es la unidad de QA: lo que lo compone (parámetros, variables que les
 * dan valor, triggers que lo disparan) va DENTRO. Aquí se resuelven los tags que hay que registrar otra
 * vez a partir de lo que devuelve GTM.
 *
 * Los triggers se citan por ID y las variables como `{{...}}`, sin el prefijo `[Agent] `. La relación puede
 * pasar por un grupo de triggers, por un trigger o por otra variable.
 */
import { getGtmClient, getProperty } from './client.js';
import { stripAgentPrefix } from './attribution.js';
import type { EntityType, EntityRef } from './types.js';
import type { tagmanager_v2 } from 'googleapis';
import { groupedTriggerIds, references } from '../catalog/config-fingerprint.js';

type Schema$Tag = tagmanager_v2.Schema$Tag;
type Schema$Trigger = tagmanager_v2.Schema$Trigger;

/** Los nombres de variables que cita una configuración, a cualquier profundidad. */
const variablesIn = (value: unknown): string[] => references(value).map((name) => stripAgentPrefix(name.trim()));

/** Sigue una relación hasta que no aparece nada nuevo: quién usa a quién usa esto. */
function closure(start: string, usersOf: (id: string) => string[]): Set<string> {
  const found = new Set([start]);
  // Un Set se recorre también con lo que se le agrega durante el recorrido.
  for (const id of found) for (const user of usersOf(id)) found.add(user);
  return found;
}

const withGroups = (triggers: Schema$Trigger[], triggerId: string) =>
  closure(triggerId, (id) =>
    triggers.filter((trigger) => groupedTriggerIds(trigger).includes(id)).map((trigger) => trigger.triggerId ?? '')
  );

const usesTrigger = (tag: Schema$Tag, triggerIds: ReadonlySet<string>) =>
  [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])].some((id) => triggerIds.has(id));

/**
 * Dado el entityId de una entidad del workspace, resuelve los tags que forman parte de su contexto:
 *
 * - **tag** → ese tag.
 * - **trigger** → los tags que lo usan para activarse o como excepción, también dentro de un grupo.
 * - **variable** → los tags que la citan, o que usan un trigger u otra variable que la cita.
 *
 * Devuelve `[]` para entidades huérfanas (ningún tag las usa).
 */
export async function resolveContextHeadIds(
  propertyAlias: string,
  workspaceId: string,
  entityId: string,
  entityType: EntityType,
  /**
   * Nombre que quien llama YA tiene de la entidad (`gtm_create_tag` devuelve el tag creado). Para un `tag`
   * se usa este valor y se ahorra una llamada a GTM.
   */
  entityName?: string
): Promise<EntityRef[]> {
  if (entityType === 'tag') {
    return [{ entityType: 'tag', entityId, entityName: entityName || entityId }];
  }
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);

  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    entityType === 'variable' ? client.listVariables(property, workspaceId) : [],
  ]);
  let isUser: (tag: Schema$Tag) => boolean = () => false;
  if (entityType === 'trigger') {
    const ids = withGroups(triggers, entityId);
    isUser = (tag) => usesTrigger(tag, ids);
  } else if (entityType === 'variable') {
    const variable = variables.find((item) => item.variableId === entityId);
    if (!variable?.name) return [];
    const names = closure(stripAgentPrefix(variable.name), (name) =>
      variables.filter((item) => variablesIn(item).includes(name)).map((item) => stripAgentPrefix(item.name ?? ''))
    );
    const cites = (value: unknown) => variablesIn(value).some((name) => names.has(name));
    const ids = new Set(
      triggers.filter(cites).flatMap((trigger) => [...withGroups(triggers, trigger.triggerId ?? '')])
    );
    isUser = (tag) => cites(tag) || usesTrigger(tag, ids);
  }
  return tags
    .filter(isUser)
    .map((tag) => ({ entityType: 'tag', entityId: tag.tagId ?? '', entityName: stripAgentPrefix(tag.name ?? '') }));
}
