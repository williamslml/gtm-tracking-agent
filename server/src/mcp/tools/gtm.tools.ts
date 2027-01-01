/** Herramientas gtm_* de docs/API.md, con la firma exacta documentada ahí. */
import { pickDefaultWorkspaceId } from '../../gtm/api/workspaces.js';
import {
  getGtmClient,
  getProperty,
  setActiveWorkspace,
  type GtmClient,
  type GtmPropertyRecord,
} from '../../gtm/client.js';
import { bindQaEnvironment, type QaEnvironmentBinding } from '../../gtm/environments.js';
import { validateCustomHTML } from '../../security/validator.js';
import { isManagedEntity, stripAgentPrefix } from '../../gtm/attribution.js';
import { gtmTagToEntity, gtmTriggerToEntity, gtmVariableToEntity } from '../../gtm/mappers.js';
import type { Entity, EntityType } from '../../gtm/types.js';
import { reassignPendingItemsWorkspace } from '../../gtm/pending-items.js';
import { childLogger } from '../../lib/logger.js';
import { groupedTriggerIds, references } from '../../catalog/config-fingerprint.js';
import { detectTaggingStyle, type TaggingStyleDetection } from '../../gtm/tagging-style-detection.js';
import { isSimilarName } from '../../lib/similarity.js';
export {
  gtm_create_trigger,
  gtm_update_trigger,
  gtm_enable_built_in_variables,
  gtm_create_variable,
  missingExtraBases,
  ensurePlatformExtraBases,
  gtm_create_tag,
  gtm_register_pending_item,
  gtm_update_tag,
  gtm_pause_tag,
  gtm_unpause_tag,
} from './gtm-write.tools.js';
export {
  gtm_delete_tag,
  gtm_delete_trigger,
  gtm_delete_variable,
  deleteElements,
  gtm_adopt_entity,
} from './gtm-delete.tools.js';
export {
  gtm_list_templates,
  gtm_ensure_template_installed,
  gtm_get_template,
  gtm_get_platform_status,
} from './gtm-templates.tools.js';
export {
  gtm_create_version,
  gtm_delete_version,
  gtm_list_discarded_versions,
  gtm_cleanup_discarded_versions,
} from './gtm-versions.tools.js';
export { gtm_get_workspace_status, gtm_sync_workspace, gtm_resolve_conflict } from './gtm-workspace-sync.tools.js';
export { accountIdFromParams } from './gtm-tag-checks.js';

const log = childLogger('mcp.gtm.tools');

// --- Lectura y contexto ---

export interface ElementSummary {
  type: EntityType;
  id: string;
  name: string;
  /** El tipo de GTM: `gaawe`, `html`, `click`, `v`… */
  kind: string | null;
  managed: boolean;
  paused?: boolean;
  firingTriggerIds?: string[];
}

const withoutAccents = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Un resumen de lo que hay, para buscar. Para la configuración completa está `readWorkspaceElement`. */
export async function gtm_list_workspace_elements(
  propertyAlias: string,
  workspaceId: string,
  { type, search }: { type?: EntityType; search?: string } = {}
): Promise<ElementSummary[]> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const wanted = (kind: EntityType) => type === undefined || type === kind;
  const [tags, triggers, variables] = await Promise.all([
    wanted('tag') ? client.listTags(property, workspaceId) : [],
    wanted('trigger') ? client.listTriggers(property, workspaceId) : [],
    wanted('variable') ? client.listVariables(property, workspaceId) : [],
  ]);
  const row = (entityType: EntityType, id: string, item: { name?: string | null; type?: string | null }) => ({
    type: entityType,
    id,
    name: item.name ?? '',
    kind: item.type ?? null,
    managed: isManagedEntity(propertyAlias, entityType, id),
  });
  const rows: ElementSummary[] = [
    ...tags.map((tag) => ({
      ...row('tag', tag.tagId ?? '', tag),
      ...(tag.paused ? { paused: true } : {}),
      firingTriggerIds: tag.firingTriggerId ?? [],
    })),
    ...triggers.map((trigger) => row('trigger', trigger.triggerId ?? '', trigger)),
    ...variables.map((variable) => row('variable', variable.variableId ?? '', variable)),
  ];
  const words = withoutAccents(search ?? '')
    .split(/\s+/)
    .filter(Boolean);
  return rows.filter((item) => {
    const text = withoutAccents(`${item.name} ${item.kind}`);
    return words.every((word) => text.includes(word));
  });
}

/** La configuración completa de un elemento. */
export async function readWorkspaceElement(
  propertyAlias: string,
  workspaceId: string,
  type: EntityType,
  id: string
): Promise<Entity> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  if (type === 'tag') return gtmTagToEntity(await client.getTag(property, workspaceId, id));
  if (type === 'trigger') return gtmTriggerToEntity(await client.getTrigger(property, workspaceId, id));
  return gtmVariableToEntity(await client.getVariable(property, workspaceId, id));
}

export async function gtm_scan_existing_container(propertyAlias: string): Promise<{ existingEntityCount: number }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const workspaceId = property.activeWorkspaceId ?? pickDefaultWorkspaceId(await client.listWorkspaces(property));
  if (!workspaceId) return { existingEntityCount: 0 };
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  // Solo cuenta lo que ya existía. No lo registra ni lo toca: eso pasa únicamente con gtm_adopt_entity, si se
  // pide.
  return { existingEntityCount: tags.length + triggers.length + variables.length };
}

/**
 * Cómo está etiquetado hoy el contenedor (solo lectura, sobre la versión publicada): cuántos eventos usan
 * el SDK y cuántos el estilo nativo, con ejemplos de los nativos, más los estilos que la propiedad admite.
 * Sirve para seguir cómo están hechos los eventos parecidos (ver gtm/tagging-style.ts).
 */
export async function gtm_detect_tagging_style(propertyAlias: string): Promise<TaggingStyleDetection> {
  return detectTaggingStyle(propertyAlias);
}

async function listEntitiesByType(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  type: EntityType
): Promise<Entity[]> {
  switch (type) {
    case 'tag':
      return (await client.listTags(property, workspaceId)).map(gtmTagToEntity);
    case 'trigger':
      return (await client.listTriggers(property, workspaceId)).map(gtmTriggerToEntity);
    case 'variable':
      return (await client.listVariables(property, workspaceId)).map(gtmVariableToEntity);
  }
}

/**
 * Nunca adivina. Si más de una entidad coincide exacto con el nombre (GTM permite duplicados), no se elige
 * ninguna: todas quedan en `similarMatches` para que la persona aclare.
 *
 * Separada de `gtm_find_entity_by_name` para probarla sin GTM: es lógica pura sobre una lista ya obtenida.
 */
export function matchEntitiesByName(
  entities: Entity[],
  nameQuery: string
): { exactMatch: Entity | null; similarMatches: Entity[] } {
  const normalize = (name: string) => stripAgentPrefix(name).trim().toLowerCase();
  const target = normalize(nameQuery);

  const exactCandidates: Entity[] = [];
  const similarMatches: Entity[] = [];

  for (const entity of entities) {
    const candidate = normalize(entity.name);
    if (candidate === target) {
      exactCandidates.push(entity);
    } else if (isSimilarName(candidate, target)) {
      similarMatches.push(entity);
    }
  }

  if (exactCandidates.length > 1) {
    similarMatches.unshift(...exactCandidates);
    return { exactMatch: null, similarMatches };
  }

  return { exactMatch: exactCandidates[0] ?? null, similarMatches };
}

export async function gtm_find_entity_by_name(
  propertyAlias: string,
  workspaceId: string,
  type: EntityType,
  nameQuery: string
): Promise<{ exactMatch: Entity | null; similarMatches: Entity[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const entities = await listEntitiesByType(client, property, workspaceId, type);
  return matchEntitiesByName(entities, nameQuery);
}

// --- Workspaces ---

export async function gtm_get_or_create_active_workspace(propertyAlias: string): Promise<{ workspaceId: string }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const active = property.activeWorkspaceId;
  // Publicar o crear una versión desde la web de GTM borra el workspace.
  if (active && (await client.listWorkspaces(property)).some((workspace) => workspace.workspaceId === active))
    return { workspaceId: active };

  const workspaceId = await client.getOrCreateDefaultWorkspace(property);
  await setActiveWorkspace(propertyAlias, workspaceId);
  if (active) await reassignPendingItemsWorkspace(propertyAlias, active, workspaceId);
  return { workspaceId };
}

/**
 * Workspace aparte, solo a pedido: a diferencia del acumulado por defecto, siempre crea uno nuevo.
 * `reason` solo queda en el registro técnico.
 */
export async function gtm_create_isolated_workspace(
  propertyAlias: string,
  name: string,
  reason: string
): Promise<{ workspaceId: string }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const workspaceId = await client.createWorkspace(property, name);
  log.info({ propertyAlias, workspaceId, name, reason }, 'workspace aislado creado bajo petición explícita');
  return { workspaceId };
}

// --- QA ---

interface NotCompiled {
  tags: string[];
  variables: string[];
}

/** GTM solo compila lo que usa un tag con trigger: el código de lo demás pasa la revisión aunque no sea válido. */
async function notCompiled(client: GtmClient, property: GtmPropertyRecord, workspaceId: string): Promise<NotCompiled> {
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  const compiled = new Set(tags.filter((tag) => (tag.firingTriggerId ?? []).length > 0));
  // Recorrer un Set alcanza también lo que se le agrega durante el recorrido.
  for (const tag of compiled) {
    for (const { tagName } of [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])]) {
      const other = tags.find((item) => item.name === tagName);
      if (other) compiled.add(other);
    }
  }
  const used = new Set(
    [...compiled].flatMap((tag) => [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])])
  );
  for (const id of used)
    for (const member of groupedTriggerIds(triggers.find((trigger) => trigger.triggerId === id))) used.add(member);
  const names = new Set(references([[...compiled], triggers.filter((trigger) => used.has(trigger.triggerId ?? ''))]));
  for (const name of names)
    for (const other of references(variables.find((variable) => variable.name === name))) names.add(other);
  return {
    tags: tags.filter((tag) => tag.type === 'html' && !compiled.has(tag)).map((tag) => tag.name ?? ''),
    variables: variables
      .filter((variable) => variable.type === 'jsm' && !names.has(variable.name ?? ''))
      .map((variable) => variable.name ?? ''),
  };
}

/**
 * Pre-chequeo gratuito antes de gastar una versión real de GTM (Etapa 0 del
 * flujo de dos etapas). No crea versión ni consume el workspace.
 */
export async function gtm_quick_preview_check(
  propertyAlias: string,
  workspaceId: string
): Promise<{
  compilerError: boolean;
  syncStatus: { mergeConflict: boolean; syncError: boolean };
  notChecked: NotCompiled | null;
}> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const result = await client.quickPreview(property, workspaceId);
  return {
    compilerError: result.compilerError ?? false,
    syncStatus: {
      mergeConflict: result.syncStatus?.mergeConflict ?? false,
      syncError: result.syncStatus?.syncError ?? false,
    },
    notChecked: await notCompiled(client, property, workspaceId).catch((error: unknown) => {
      log.warn({ propertyAlias, error }, 'no se pudo leer qué quedó sin compilar');
      return null;
    }),
  };
}

/**
 * Usa el environment `latest`, en solo lectura, para cargar en el navegador la versión de prueba.
 */
export async function gtm_bind_qa_environment(
  propertyAlias: string,
  containerVersionId: string
): Promise<QaEnvironmentBinding> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  return bindQaEnvironment(client, property, containerVersionId);
}

// --- Validación ---

/**
 * Primera línea de defensa contra Custom HTML peligroso — no reemplaza la
 * revisión humana obligatoria antes de publicar (regla no negociable de
 * CLAUDE.md/SECURITY.md).
 */
export async function gtm_validate_custom_html(
  html: string
): Promise<{ valid: boolean; errors: string[]; warnings: string[] }> {
  return validateCustomHTML(html);
}

// --- Documentación ---
export { gtm_export_catalog } from '../../catalog/export.js';
