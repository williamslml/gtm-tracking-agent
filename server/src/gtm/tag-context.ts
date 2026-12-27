/**
 * Contexto completo del tag. El tag es la unidad de QA: lo que lo compone (parámetros, variables que les
 * dan valor, triggers que lo disparan) va DENTRO. Aquí se resuelven los tags que hay que registrar otra
 * vez a partir de lo que devuelve GTM.
 *
 * Las relaciones salen del `raw` de GTM (la forma de `Schema$Tag`, `Schema$Trigger`, `Schema$Variable`):
 * `firingTriggerId` por ID y `{{...}}` en `parameter[].value`, sin el prefijo `[Agent] `.
 */
import { getGtmClient, getProperty } from './client.js';
import { stripAgentPrefix } from './attribution.js';
import type { EntityType, EntityRef, Tag, Variable } from './types.js';

const VARIABLE_REFERENCE = /\{\{([^}]+)\}\}/g;

function variableNameFromRaw(raw: unknown): string | null {
  return typeof raw === 'object' && raw !== null && 'name' in raw
    ? stripAgentPrefix(((raw as { name: unknown })?.name as string) ?? '')
    : null;
}

/**
 * Extrae los IDs de tags cuyo `firingTriggerId` incluye al trigger dado.
 * Con `raw` del tag (Schema$Tag), no del tag stripeado — el `firingTriggerId`
 * es un ID, así que no hace falta normalizar nombres.
 *
 * Exportada también para `gtm_delete_trigger`: reusa el mismo chequeo de
 * referencias, sin reimplementar nada.
 */
export function resolveTriggerToHeadIds(tags: Tag[], triggerId: string): string[] {
  return tags
    .filter((tag) => {
      const ids = (tag.raw as { firingTriggerId?: unknown } | undefined)?.firingTriggerId;
      return Array.isArray(ids) && (ids as string[]).includes(triggerId);
    })
    .map((tag) => tag.entityId);
}

/**
 * Extrae el nombre de la variable a partir de su entityId (buscándola en la
 * lista de variables del workspace) y resuelve los tags que la referencian
 * via `{{nombre}}` en `raw.parameter[].value`. Compara sin el prefijo `[Agent] `,
 * que algunos contenedores todavía traen.
 *
 * Exportada también para `gtm_delete_variable` (mismo motivo que
 * resolveTriggerToHeadIds).
 */
export function resolveVariableToHeadIds(tags: Tag[], variables: Variable[], variableId: string): string[] {
  const variable = variables.find((v) => v.entityId === variableId);
  if (!variable) return [];
  const varName = variableNameFromRaw(variable.raw);
  if (!varName) return [];

  return tags
    .filter((tag) => {
      const raw = tag.raw as { parameter?: Array<{ value?: string; list?: Array<{ value?: string }> }> } | undefined;
      return tagReferencesVariable(raw, varName);
    })
    .map((tag) => tag.entityId);
}

/**
 * Escaneo recursivo de templates `{{...}}` en `raw.parameter` — aplanando
 * listas y entradas anidadas.
 */
function tagReferencesVariable(raw: unknown, varName: string): boolean {
  const param = (raw as { parameter?: unknown } | undefined)?.parameter;
  if (!Array.isArray(param)) return false;

  // Una referencia puede ir sola o dentro de un texto (Custom HTML, concatenaciones).
  const match = (value: string): boolean =>
    [...value.matchAll(VARIABLE_REFERENCE)].some((m) => stripAgentPrefix(m[1]!.trim()) === varName);

  const visit = (entries: unknown): boolean => {
    if (!Array.isArray(entries)) return false;
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue;
      const record = entry as { value?: unknown; list?: unknown; map?: unknown };
      if (Array.isArray(record.list) && visit(record.list)) return true;
      // Las tablas de parámetros (ej. GA4) son listas de maps.
      if (Array.isArray(record.map) && visit(record.map)) return true;
      if (typeof record.value === 'string' && match(record.value)) return true;
    }
    return false;
  };

  return visit(param);
}

/**
 * Dado el entityId de una entidad del workspace, resuelve los tags que forman parte de su contexto:
 *
 * - **tag** → ese tag.
 * - **trigger** → todos los tags cuyo `firingTriggerId` incluye ese trigger.
 * - **variable** → todos los tags cuyo `raw.parameter` referencia `{{nombre-de-la-variable}}`.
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

  let headIds: string[];
  if (entityType === 'trigger') {
    headIds = resolveTriggerToHeadIds(tags, entityId);
  } else if (entityType === 'variable') {
    headIds = resolveVariableToHeadIds(tags, variables, entityId);
  } else {
    headIds = [];
  }

  const unique = [...new Set(headIds)];
  return unique.map((id) => {
    const tag = tags.find((t) => t.entityId === id);
    return { entityType: 'tag' as const, entityId: id, entityName: tag?.name ?? id };
  });
}
