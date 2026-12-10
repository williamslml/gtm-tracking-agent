/**
 * Implementación de las herramientas gtm_* definidas en API.md.
 * Cada función debe respetar exactamente la firma documentada ahí.
 *
 * Fase 1 (ver ARCHITECTURE.md, "Fases de construcción"): lectura/creación
 * básicas + registro de propiedades + atribución de entidades.
 * Fase 2: reutilización por nombre (`gtm_find_entity_by_name`) + el
 * servidor MCP que expone estas funciones como tools (ver ./mcp/server.ts).
 *
 * Recordatorio de SECURITY.md: gtm_publish_version y gtm_rollback_to_version
 * requieren approvalRecordId verificado server-side — nunca confiar en el
 * valor que llega desde la llamada de herramienta del modelo de IA.
 */
import { getGtmClientForCredential, getProperty, setActiveWorkspace, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { bindQaEnvironment, type QaEnvironmentBinding } from '../../gtm/environments.js';
import { validateCustomHTML } from '../../security/validator.js';
import { stripAgentPrefix } from '../../gtm/attribution.js';
import { gtmTagToEntity, gtmTriggerToEntity, gtmVariableToEntity } from '../../gtm/mappers.js';
import type { Entity, EntityType, Tag, Trigger, Variable } from '../../gtm/types.js';
import { childLogger } from '../../lib/logger.js';
import { detectTaggingStyle, type TaggingStyleDetection } from '../../gtm/tagging-style-detection.js';
import { isSimilarName } from '../../lib/similarity.js';
export { gtm_create_trigger, gtm_update_trigger, gtm_enable_built_in_variables, gtm_create_variable, missingExtraBases, ensurePlatformExtraBases, gtm_create_tag, gtm_register_pending_item, gtm_update_tag, gtm_pause_tag, gtm_unpause_tag } from './gtm-write.tools.js';
export { gtm_delete_tag, gtm_delete_trigger, gtm_delete_variable, gtm_adopt_entity } from './gtm-delete.tools.js';
export { gtm_list_templates, gtm_ensure_template_installed, gtm_get_template, gtm_get_platform_status, gtm_ensure_tracking_sdk_installed } from './gtm-templates.tools.js';
export { gtm_create_version, gtm_delete_version, gtm_cleanup_discarded_versions, gtm_publish_version, gtm_rollback_to_version } from './gtm-versions.tools.js';
export { gtm_get_workspace_status, gtm_sync_workspace, gtm_resolve_conflict } from './gtm-workspace-sync.tools.js';
export { accountIdFromParams } from './gtm-tag-checks.js';

const log = childLogger('mcp.gtm.tools');

// --- Lectura y contexto ---

export async function gtm_list_workspace_elements(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<{ tags: Tag[]; triggers: Trigger[]; variables: Variable[] }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  return {
    tags: tags.map(gtmTagToEntity),
    triggers: triggers.map(gtmTriggerToEntity),
    variables: variables.map(gtmVariableToEntity),
  };
}

export async function gtm_scan_existing_container(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<{ existingEntityCount: number }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const workspaceId = property.activeWorkspaceId ?? (await client.getOrCreateDefaultWorkspace(property));
  const [tags, triggers, variables] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  // Sólo cuenta lo que ya existía — no lo registra en agent_managed_entities
  // ni lo toca (ver REQUIREMENTS.md 14.3): eso pasa únicamente vía
  // gtm_adopt_entity, si se pide explícitamente.
  return { existingEntityCount: tags.length + triggers.length + variables.length };
}

/**
 * Cómo está etiquetado hoy el contenedor (solo lectura, sobre la versión
 * publicada): cuántos eventos usan el SDK y cuántos el estilo nativo, con
 * ejemplos de los nativos, más los estilos que la propiedad admite. Con los
 * dos estilos admitidos, el chat lo usa para seguir cómo están hechos los
 * eventos parecidos del contenedor (ver gtm/tagging-style.ts).
 */
export async function gtm_detect_tagging_style(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<TaggingStyleDetection> {
  return detectTaggingStyle(propertyAlias, credential);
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
 * Regla de blueprint sección 13: nunca adivinar ante ambigüedad. Si más de
 * una entidad calza exacto con el nombre (nombres duplicados en GTM son
 * posibles, la API no los impide), no se elige ninguna automáticamente —
 * todas quedan en `similarMatches` para que se pida desambiguación.
 *
 * Separada de `gtm_find_entity_by_name` para poder testearla sin mockear
 * `googleapis` ni la DB — es lógica pura sobre una lista ya obtenida.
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
  nameQuery: string,
  credential?: ResolvedGtmCredential
): Promise<{ exactMatch: Entity | null; similarMatches: Entity[] }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const entities = await listEntitiesByType(client, property, workspaceId, type);
  return matchEntitiesByName(entities, nameQuery);
}

// --- Workspaces ---

export async function gtm_get_or_create_active_workspace(
  propertyAlias: string,
  credential?: ResolvedGtmCredential
): Promise<{ workspaceId: string }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  if (property.activeWorkspaceId) return { workspaceId: property.activeWorkspaceId };

  const workspaceId = await client.getOrCreateDefaultWorkspace(property);
  await setActiveWorkspace(propertyAlias, workspaceId);
  return { workspaceId };
}

/**
 * Escape hatch bajo petición explícita (ver ARCHITECTURE.md sección 5.3) —
 * a diferencia del workspace acumulado por defecto, este siempre crea uno
 * nuevo, nunca reutiliza. `reason` no se persiste (no hay ninguna tabla
 * documentada para eso en DATABASE.md), solo se loguea para trazabilidad.
 */
export async function gtm_create_isolated_workspace(
  propertyAlias: string,
  name: string,
  reason: string,
  credential?: ResolvedGtmCredential
): Promise<{ workspaceId: string }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const workspaceId = await client.createWorkspace(property, name);
  log.info({ propertyAlias, workspaceId, name, reason }, 'workspace aislado creado bajo petición explícita');
  return { workspaceId };
}

// --- QA vía Environments (Fase 3, ver ARCHITECTURE.md secciones 7 y 8) ---

/**
 * Pre-chequeo gratuito antes de gastar una versión real de GTM (Etapa 0 del
 * flujo de dos etapas). No crea versión ni consume el workspace.
 */
export async function gtm_quick_preview_check(
  propertyAlias: string,
  workspaceId: string,
  credential?: ResolvedGtmCredential
): Promise<{ compilerError: boolean; syncStatus: { mergeConflict: boolean; syncError: boolean } }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const result = await client.quickPreview(property, workspaceId);
  return {
    compilerError: result.compilerError ?? false,
    syncStatus: {
      mergeConflict: result.syncStatus?.mergeConflict ?? false,
      syncError: result.syncStatus?.syncError ?? false,
    },
  };
}

/**
 * Crea (primera vez) o reutiliza (ciclos siguientes) el environment tipo
 * 'user' que sirve de mecanismo de Preview real para QA de navegador.
 */
export async function gtm_bind_qa_environment(
  propertyAlias: string,
  containerVersionId: string,
  credential?: ResolvedGtmCredential
): Promise<QaEnvironmentBinding> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  return bindQaEnvironment(client, property, containerVersionId);
}

// --- Validación (Fase 4, ver SECURITY.md sección 20) ---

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

// --- Documentación (Fase 6) ---
export { gtm_export_catalog } from '../../catalog/export.js';
export { gtm_query_catalog } from '../../catalog/query.js';

