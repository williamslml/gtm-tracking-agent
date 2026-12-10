/**
 * Herramientas gtm_* de creación y edición de tags, triggers y variables, más el registro del item pendiente.
 */
import type { tagmanager_v2 } from 'googleapis';
import { getGtmClientForCredential, getProperty, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import {
  BUILT_IN_VARIABLES,
  TYPE_SPECIFIC_TRIGGER_FIELDS,
  assertValidTriggerConfig,
  builtInTypesForNames,
  normalizeTriggerType,
  referencedVariableNames,
  resolveBuiltInVariableType,
} from '../../gtm/native-triggers.js';
import { type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { registerPendingItem, getMostRecentPendingItemForEntity } from '../../gtm/pending-items.js';
import { resolveQaSpecTaggingStyle } from '../../gtm/tagging-style-qa.js';
import { resolveDiscoveryScreenshot } from '../../gtm/discovery-screenshot.js';
import { resolveContextHeadIds } from '../../gtm/tag-context.js';
import { getPlatformSpec, type PlatformBaseSpec, type PlatformSpec } from '../../gtm/platform-catalog.js';
import { ensureAgentFolder, recordAgentEntity, setPauseReason, withAgentPrefix } from '../../gtm/attribution.js';
import { gtmTagToEntity, gtmTriggerToEntity, gtmVariableToEntity, mergeTagPatch, tagConfigToPayload, triggerConfigToPayload, variableConfigToPayload } from '../../gtm/mappers.js';
import { resolveEventTagFiringTrigger, tagHtmlFromPayload } from '../../gtm/event-tag-trigger.js';
import type { EntityRef, QASpec, Tag, TagConfig, Trigger, TriggerConfig, Variable, VariableConfig } from '../../gtm/types.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';
import {
  assertCustomHtmlIsSafe,
  assertEventNameFilters,
  assertTagAllowedForTaggingStyles,
  assertVariableReferencesExist,
  resolveTagTypeForWrite,
} from './gtm-tag-checks.js';

const log = childLogger('mcp.gtm.tools');

export async function gtm_create_trigger(
  propertyAlias: string,
  workspaceId: string,
  config: TriggerConfig,
  credential?: ResolvedGtmCredential
): Promise<Trigger> {
  assertEventNameFilters(config);
  assertValidTriggerConfig(config, 'create');
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const payload = triggerConfigToPayload({ ...config, name: withAgentPrefix(config.name) });
  // Las integradas que usan las condiciones (Click Element, Form ID…) se
  // habilitan antes: una condición sobre una integrada apagada nunca se cumple.
  await enableBuiltInVariableTypes(client, property, workspaceId, builtInTypesForTrigger(payload));
  const created = await client.createTrigger(property, workspaceId, payload);
  if (!created.triggerId) {
    throw new AppError('GTM_API_ERROR', 'GTM no devolvió triggerId al crear el trigger');
  }
  await ensureAgentFolder(client, property, workspaceId, { triggerId: [created.triggerId] });
  await recordAgentEntity(propertyAlias, 'trigger', created.triggerId);
  return gtmTriggerToEntity(created);
}

function builtInTypesForTrigger(trigger: tagmanager_v2.Schema$Trigger): string[] {
  return builtInTypesForNames(referencedVariableNames([...(trigger.filter ?? []), ...(trigger.autoEventFilter ?? [])]));
}

/**
 * Habilita las integradas que falten (idempotente: las ya habilitadas no se
 * vuelven a crear, porque GTM rechaza habilitar dos veces la misma).
 */
async function enableBuiltInVariableTypes(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  types: string[]
): Promise<{ enabled: string[]; alreadyEnabled: string[] }> {
  if (types.length === 0) return { enabled: [], alreadyEnabled: [] };
  const current = new Set(
    (await client.listBuiltInVariables(property, workspaceId)).map((variable) => (variable.type ?? '').toLowerCase())
  );
  const alreadyEnabled = types.filter((type) => current.has(type.toLowerCase()));
  const enabled = types.filter((type) => !current.has(type.toLowerCase()));
  if (enabled.length > 0) await client.createBuiltInVariables(property, workspaceId, enabled);
  return { enabled, alreadyEnabled };
}

/**
 * Habilita variables integradas de GTM en el workspace (estilo nativo: Click
 * Text, Form ID, Page Path, Scroll Depth Threshold…). Acepta el nombre que se
 * usa en `{{...}}` o el tipo de la API; solo las de la lista cerrada de
 * `BUILT_IN_VARIABLES` (gtm/native-triggers.ts). Idempotente.
 */
export async function gtm_enable_built_in_variables(
  propertyAlias: string,
  workspaceId: string,
  types: string[],
  credential?: ResolvedGtmCredential
): Promise<{ enabled: string[]; alreadyEnabled: string[] }> {
  if (types.length === 0) throw new AppError('VALIDATION_ERROR', 'Indica al menos una variable integrada para habilitar.');
  const unknown = types.filter((type) => resolveBuiltInVariableType(type) === null);
  if (unknown.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Variables integradas no admitidas: ${unknown.join(', ')}. Usa una de: ${Object.keys(BUILT_IN_VARIABLES).join(', ')}.`
    );
  }
  const resolved = [...new Set(types.map((type) => resolveBuiltInVariableType(type) as string))];
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  return enableBuiltInVariableTypes(client, property, workspaceId, resolved);
}

/**
 * Edita un trigger: los campos del parche pisan los actuales y el resto se
 * conserva. Si cambia el tipo, se descartan los campos que dependen del tipo
 * anterior (filtros de Custom Event, espera de etiquetas, Timer, parámetros de
 * visibilidad o scroll), para no dejar una mezcla que GTM rechace o que nunca
 * dispare. Mismas validaciones que `gtm_create_trigger`.
 */
export async function gtm_update_trigger(
  propertyAlias: string,
  workspaceId: string,
  triggerId: string,
  patch: Partial<TriggerConfig>,
  credential?: ResolvedGtmCredential
): Promise<Trigger> {
  assertEventNameFilters(patch);
  assertValidTriggerConfig(patch, 'update');
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const current = await client.getTrigger(property, workspaceId, triggerId);
  const typeChanged =
    patch.type !== undefined && normalizeTriggerType(patch.type) !== normalizeTriggerType(current.type ?? '');
  const base: tagmanager_v2.Schema$Trigger = { ...current };
  if (typeChanged) {
    for (const field of TYPE_SPECIFIC_TRIGGER_FIELDS) delete base[field];
  }
  const payload: tagmanager_v2.Schema$Trigger = {
    ...base,
    ...triggerConfigToPayload({ ...patch, ...(patch.name !== undefined ? { name: withAgentPrefix(patch.name) } : {}) }),
  };
  await enableBuiltInVariableTypes(client, property, workspaceId, builtInTypesForTrigger(payload));
  const updated = await client.updateTrigger(property, workspaceId, triggerId, payload);
  return gtmTriggerToEntity(updated);
}

/**
 * Crea una variable en el workspace. El caso que la justifica es la **Data
 * Layer Variable** (`type: 'v'`, `parameter: [{key: 'name', value:
 * 'event_data.<parámetro>'}, {key: 'dataLayerVersion', value: '2'}]`), que es
 * como un tag de plataforma (GA4 `gaawe`, una plantilla de Meta/TikTok/etc.)
 * lee un dato del evento: el tag la referencia como `{{DataLayer - section}}`.
 *
 * Idempotencia: igual que el resto del flujo, quien llama debe buscar antes
 * (`gtm_find_entity_by_name`/`gtm_list_workspace_elements`) y reusar la
 * variable si ya existe — esta tool siempre crea.
 */
export async function gtm_create_variable(
  propertyAlias: string,
  workspaceId: string,
  config: VariableConfig,
  credential?: ResolvedGtmCredential
): Promise<Variable> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const payload = variableConfigToPayload({ ...config, name: withAgentPrefix(config.name) });
  const created = await client.createVariable(property, workspaceId, payload);
  if (!created.variableId) {
    throw new AppError('GTM_API_ERROR', 'GTM no devolvió variableId al crear la variable');
  }
  await ensureAgentFolder(client, property, workspaceId, { variableId: [created.variableId] });
  await recordAgentEntity(propertyAlias, 'variable', created.variableId);
  return gtmVariableToEntity(created);
}

/** Trigger de Inicialización por defecto de GTM (global, corre antes que todo). */
const INIT_TRIGGER_ID_FALLBACK = '2147479553';

/**
 * Qué bases EXTRA le faltan a la plataforma, según lo que ya hay en el contenedor.
 *
 * Es la regla pedida por el usuario (2026-09-19): *"debe detectar si está
 * instalado o no … si está instalado simplemente no hace nada, si no, se crea"*.
 * La detección es **por tipo de tag**, así que da igual cómo se llame la etiqueta
 * o quién la haya creado antes. Puro a propósito: la decisión se testea sola.
 */
export function missingExtraBases(
  spec: PlatformSpec | undefined,
  tiposInstalados: readonly string[]
): PlatformBaseSpec[] {
  const instalados = new Set(tiposInstalados.filter(Boolean).map((tipo) => tipo.toLowerCase()));
  return (spec?.extraBases ?? []).filter(
    (extra) => Boolean(extra.tagType) && !instalados.has(String(extra.tagType).toLowerCase())
  );
}

/**
 * Asegura las bases EXTRA de una plataforma (`extraBases` del catálogo): hoy la
 * **Vinculación de conversiones** (`gclidw`) que Ads y Floodlight necesitan y que
 * es infraestructura sin ID del cliente — una sola sirve para las dos plataformas.
 *
 * Se llama al crear cualquier tag de una plataforma que las declare: si ya existe
 * una etiqueta de ese tipo en el contenedor no hace nada (ni la duplica ni la
 * renombra); si no existe, la crea en el trigger de **Inicialización** (todas las
 * bases son INIT, regla del usuario).
 */
export async function ensurePlatformExtraBases(
  propertyAlias: string,
  workspaceId: string,
  platform: string,
  credential?: ResolvedGtmCredential
): Promise<{ creadas: string[]; existentes: string[] }> {
  const spec = getPlatformSpec(platform);
  if (!spec?.extraBases?.length) return { creadas: [], existentes: [] };

  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const tags = await client.listTags(property, workspaceId);
  const faltantes = missingExtraBases(spec, tags.map((tag) => String(tag.type ?? '')));
  const existentes = (spec.extraBases ?? [])
    .filter((extra) => !faltantes.includes(extra))
    .map((extra) => extra.nameHint);
  if (faltantes.length === 0) return { creadas: [], existentes };

  // Trigger de Inicialización del contenedor (global). Se busca por tipo, no por
  // nombre ni por id fijo: cada contenedor puede tener el suyo.
  const triggers = await client.listTriggers(property, workspaceId).catch(() => []);
  const init = triggers.find((trigger) => String(trigger.type ?? '').toLowerCase() === 'init');
  const firingTriggerId = [String(init?.triggerId ?? INIT_TRIGGER_ID_FALLBACK)];

  const creadas: string[] = [];
  for (const extra of faltantes) {
    const creado = await gtm_create_tag(
      propertyAlias,
      workspaceId,
      { name: extra.nameHint, type: String(extra.tagType), firingTriggerId, parameter: [] },
      credential
    );
    creadas.push(extra.nameHint);
    log.info(
      { propertyAlias, platform, tagType: extra.tagType, tagId: creado.entityId },
      'base extra de la plataforma creada (no estaba instalada)'
    );
  }
  return { creadas, existentes };
}

export async function gtm_create_tag(
  propertyAlias: string,
  workspaceId: string,
  config: TagConfig,
  credential?: ResolvedGtmCredential
): Promise<Tag> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const type = await resolveTagTypeForWrite(
    propertyAlias,
    workspaceId,
    config.type,
    config.platform,
    config.tagRole,
    credential,
    config.parameter
  );
  const payload = tagConfigToPayload({ ...config, type, name: withAgentPrefix(config.name) });
  assertTagAllowedForTaggingStyles(property, payload);
  assertCustomHtmlIsSafe(payload);
  await assertVariableReferencesExist(client, property, workspaceId, payload.parameter ?? []);
  const trigger = await resolveEventTagFiringTrigger(
    client,
    property,
    propertyAlias,
    workspaceId,
    tagHtmlFromPayload(payload),
    payload.firingTriggerId
  );
  payload.firingTriggerId = trigger.firingTriggerIds;
  const created = await client.createTag(property, workspaceId, payload);
  if (!created.tagId) {
    throw new AppError('GTM_API_ERROR', 'GTM no devolvió tagId al crear el tag');
  }
  await ensureAgentFolder(client, property, workspaceId, { tagId: [created.tagId] });
  await recordAgentEntity(propertyAlias, 'tag', created.tagId);

  // "Si está instalado no hace nada; si no, se crea": las bases extra de la
  // plataforma (Vinculación de conversiones en Ads/Floodlight) se aseguran acá,
  // sin que el modelo tenga que acordarse. Nunca rompe la creación del tag.
  if (config.platform) {
    try {
      const extra = await ensurePlatformExtraBases(propertyAlias, workspaceId, config.platform, credential);
      if (extra.creadas.length > 0) {
        log.info({ propertyAlias, platform: config.platform, ...extra }, 'bases extra aseguradas');
      }
    } catch (error) {
      log.warn(
        { err: error, propertyAlias, platform: config.platform },
        'no se pudieron asegurar las bases extra de la plataforma'
      );
    }
  }

  return gtmTagToEntity(created);
}

/**
 * Último paso del Builder: registra el tag recién creado/modificado como
 * pendiente (pending_items) con su qaSpec (interacciones + evento esperado) —
 * no ejecuta el QA en sí, solo lo deja anotado para que la corrida posterior
 * (disparada por un humano desde el Panel de Pendientes) valide que el tag se
 * activa en el navegador y que el evento llega al dataLayer.
 *
 * `parameterDescriptions` (opcional, clave = nombre del parámetro del tag):
 * el modelo lo completa en este mismo turno, viendo el tag que acaba de
 * configurar — es el único punto de todo el flujo donde una IA con contexto
 * real de la entidad está involucrada (el ciclo de QA en sí es 100%
 * mecánico). Se fusiona en published_events_catalog.parameters recién al
 * publicar (src/catalog/reconcile.ts), nunca pisa una descripción que ya
 * exista ahí (editada a mano o de un ciclo anterior).
 *
 * `discoverySessionId`/`discoveryPickId` (opcionales, mutuamente excluyentes
 * en la práctica): el id que ya devolvió browser_find_element (automático)
 * o browser_request_manual_pick (manual, purpose 'discover') al descubrir
 * el elemento — nunca en QA, ver ARCHITECTURE.md. El modelo los reenvía
 * best-effort (ver system prompt); ninguno de los dos bloquea el registro
 * si falta o ya venció, ver gtm/discovery-screenshot.ts.
 */
export async function gtm_register_pending_item(
  propertyAlias: string,
  workspaceId: string,
  entity: EntityRef,
  qaSpec: QASpec,
  parameterDescriptions?: Record<string, string>,
  discoverySessionId?: string,
  discoveryPickId?: string
): Promise<void> {
  // Valida que la propiedad exista y que la spec corresponda al estilo del
  // evento (un evento nativo se valida por el hit de red, ver tagging-style-qa.ts).
  const property = await getProperty(propertyAlias);
  const styledQaSpec = resolveQaSpecTaggingStyle(property, qaSpec);

  const discoveryScreenshot = await resolveDiscoveryScreenshot(propertyAlias, discoverySessionId, discoveryPickId);

  // Resuelve los tags propietarios de este contexto — si la entidad es un
  // trigger o variable compartido, re-encola TODOS los tags que la usan
  // (fan-out). Un tag ya es cabecera;
  // una huérfana (sin tag que la refiera) → no-op.
  const heads = await resolveContextHeadIds(
  propertyAlias,
  workspaceId,
  entity.entityId,
  entity.entityType,
  entity.entityName
);
  if (heads.length === 0) return;

  for (const head of heads) {
    // Reutiliza el qaSpec del tag si ya tiene un item previo (mismo spec
    // del evento que el modelo configuró originalmente). Si no tiene
    // (tag nuevo sin historial), usa el spec provisto como fallback.
      const previous = await getMostRecentPendingItemForEntity(propertyAlias, head.entityId);
    await registerPendingItem(
      propertyAlias,
      workspaceId,
      head,
      previous?.qaSpec ?? styledQaSpec,
      parameterDescriptions,
      discoveryScreenshot
    );
  }
}

export async function gtm_update_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  patch: Partial<TagConfig>,
  credential?: ResolvedGtmCredential
): Promise<Tag> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  const resolvedPatch =
    patch.type !== undefined
      ? {
          ...patch,
    type: await resolveTagTypeForWrite(
      propertyAlias,
      workspaceId,
      patch.type,
      patch.platform,
      patch.tagRole,
      credential,
      patch.parameter
    ),
        }
      : patch;
  const merged = mergeTagPatch(current, resolvedPatch);
  assertTagAllowedForTaggingStyles(property, merged);
  assertCustomHtmlIsSafe(merged);
  await assertVariableReferencesExist(client, property, workspaceId, merged.parameter ?? []);
  const trigger = await resolveEventTagFiringTrigger(
    client,
    property,
    propertyAlias,
    workspaceId,
    tagHtmlFromPayload(merged),
    merged.firingTriggerId
  );
  merged.firingTriggerId = trigger.firingTriggerIds;
  const updated = await client.updateTag(property, workspaceId, tagId, merged);
  return gtmTagToEntity(updated);
}

/**
 * El truco de publicación parcial (ver ARCHITECTURE.md 12.4): pausar
 * un tag lo deja presente pero inerte en la versión que se publica, en vez
 * de esperar a que todos los items pendientes pasen QA.
 */
/**
 * `reason` es obligatorio, mismo criterio que `gtm_create_isolated_workspace`
 * — REQUIREMENTS.md "④" pide "indicación clara de qué queda pausado y por
 * qué" en el Panel de aprobación; sin forzarlo acá, no habría nada que
 * mostrar ahí. Se guarda en `agent_managed_entities.pause_reason` (GTM no
 * tiene dónde persistirlo), ver src/gtm/attribution.ts.
 */
export async function gtm_pause_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  reason: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  await client.updateTag(property, workspaceId, tagId, { ...current, paused: true });
  await setPauseReason(propertyAlias, tagId, reason);
}

export async function gtm_unpause_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  await client.updateTag(property, workspaceId, tagId, { ...current, paused: false });
  await setPauseReason(propertyAlias, tagId, null);
}
