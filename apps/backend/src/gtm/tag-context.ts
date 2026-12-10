/**
 * Contexto completo del tag: el tag
 * es la unidad de vista y de QA; lo que lo compone (parámetros, variables que
 * dan valor a esos parámetros, triggers que lo disparan) va DENTRO, no como
 * un desglose anidado. Acá se resuelven las cabeceras de contexto (los tags
 * que hay que re-encolar) a partir del raw de GTM — espejo server-side de
 * `apps/frontend/lib/tag-context.ts`, pero usando el contenedor real en vez
 * del diff.
 *
 * Las relaciones salen del `raw` de GTM (mismo shape que `Schema$Tag`,
 * `Schema$Trigger`, `Schema$Variable`): `firingTriggerId` por ID y templates
 * `{{...}}` en `parameter[].value` (con normalización `[Agent] `).
 *
 * La unidad de trabajo del QA viva en el chat se declara explícitamente
 * (plan §10); esto es el soporte de coherencia del backend para el caso
 * de entidades compartidas por múltiples tags.
 */
import { resolveAgentCredential } from './credentials.js';
import { getGtmClientForCredential, getProperty } from './client.js';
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
 * nunca tiene `[Agent]` porque es un ID, no un nombre.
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
 * via `{{nombre}}` en `raw.parameter[].value` — con normalización
 * `[Agent] ` en ambos lados (el nombre de la variable lo trae; el template
 * en el raw del tag lo trae en el contenedor real).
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
 * listas y entradas anidadas, con normalización `[Agent] ` en ambos lados
 * (el valor del template en el raw del tag viene con `[Agent] ` si el
 * modelo lo creó; el nombre de la variable en la lista del workspace viene
 * con `[Agent] ` si fue el modelo quien la nombró).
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
 * Dado el entityId de una entidad en el workspace, resuelve los tags que
 * forman parte de su contexto (las "cabeceras" del contexto QA):
 *
 * - **tag** → ese tag (ya es cabecera).
 * - **trigger** → todos los tags cuyo `firingTriggerId` incluye ese trigger.
 * - **variable** → todos los tags cuyo `raw.parameter` referencia
 *   `{{nombre-de-la-variable}}`.
 *
 * Devuelve `[]` para entidades huérfanas (ningún tag las usa).
 *
 * **Importante — §10 del plan:** la unidad de trabajo del chat declara
 * explícitamente el tag; este helper es el soporte de coherencia del backend
 * para el caso de entidades compartidas por múltiples tags.
 */
export async function resolveContextHeadIds(
  propertyAlias: string,
  workspaceId: string,
  entityId: string,
  entityType: EntityType,
  /**
   * Nombre que el caller YA tiene de la entidad (el chat lo recibe de
   * `gtm_create_tag`, que devuelve el tag creado). Para el caso `tag` se usa
   * esto en vez de consultar GTM: no hay que gastar una llamada a la API solo
   * para el nombre, y antes se guardaba el **publicId del contenedor**
   * (`GTM-XXXXXXX`) como si fuera el nombre del evento, así que el Panel de
   * Pendientes mostraba el id del contenedor en lugar de lo que se estaba
   * trackeando.
   */
  entityName?: string
): Promise<EntityRef[]> {
  if (entityType === 'tag') {
    return [{ entityType: 'tag', entityId, entityName: entityName || entityId }];
  }

  const credential = await resolveAgentCredential(propertyAlias);
  const client = getGtmClientForCredential(credential);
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
