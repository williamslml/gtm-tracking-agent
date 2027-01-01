/**
 * Herramientas gtm_* de creación y edición de tags, triggers y variables, más el registro del item pendiente.
 */
import type { tagmanager_v2 } from 'googleapis';
import { dependentsOf, readWorkspaceContent, usedByText, type Dependent } from '../../audit/impact.js';
import { getGtmClient, getProperty, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import {
  BUILT_IN_VARIABLES,
  TYPE_SPECIFIC_TRIGGER_FIELDS,
  assertValidTriggerConfig,
  builtInTypesForNames,
  normalizeTriggerType,
  referencedVariableNames,
  resolveBuiltInVariableType,
} from '../../gtm/native-triggers.js';
import { registerPendingItem, getMostRecentPendingItemForEntity } from '../../gtm/pending-items.js';
import { isSdkInstallTag } from '../../gtm/tagging-style.js';
import { platformOfTemplate } from '../../gtm/platform-suggestions.js';
import {
  assertSpecProvesTag,
  firesOnPageLoad,
  isBaseTag,
  resolveQaSpecTaggingStyle,
} from '../../gtm/tagging-style-qa.js';
import { plain, sdkEventKeys } from '../../gtm/sdk-action.js';
import { resolveDiscoveryScreenshot } from '../../gtm/discovery-screenshot.js';
import { resolveContextHeadIds } from '../../gtm/tag-context.js';
import {
  getPlatformSpec,
  type PlatformBaseSpec,
  type PlatformId,
  type PlatformSpec,
} from '../../gtm/platform-catalog.js';
import {
  assertManaged,
  ensureAgentFolder,
  getPauseReasons,
  recordAgentEntity,
  setPauseReason,
} from '../../gtm/attribution.js';
import {
  gtmTagToEntity,
  gtmTriggerToEntity,
  gtmVariableToEntity,
  mergeTagPatch,
  tagConfigToPayload,
  triggerConfigToPayload,
  variableConfigToPayload,
} from '../../gtm/mappers.js';
import { resolveEventTagFiringTrigger, tagHtmlFromPayload } from '../../gtm/event-tag-trigger.js';
import type {
  EntityRef,
  QASpec,
  Tag,
  TagConfig,
  Trigger,
  TriggerConfig,
  Variable,
  VariableConfig,
} from '../../gtm/types.js';
import { AppError } from '../../lib/errors.js';
import type { PendingItem } from '../../store/state.js';
import { childLogger } from '../../lib/logger.js';
import { toTrackingPlatform } from '../../tracking/types.js';
import {
  assertCustomHtmlIsSafe,
  assertCustomJavaScriptIsSafe,
  assertEventNameFilters,
  assertNoFixedPersonalData,
  assertTagAllowedForTaggingStyles,
  assertVariableReferencesExist,
  resolveTagTypeForWrite,
} from './gtm-tag-checks.js';

const log = childLogger('mcp.gtm.tools');

/** Repetir sin mirar podría dejarlo dos veces. */
const unconfirmed = (item: string) =>
  `GTM no confirmó si creó ${item}. Mira la lista del workspace antes de volver a intentarlo: puede que ya esté.`;

export async function gtm_create_trigger(
  propertyAlias: string,
  workspaceId: string,
  config: TriggerConfig
): Promise<Trigger> {
  assertEventNameFilters(config);
  assertValidTriggerConfig(config, 'create');
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const payload = triggerConfigToPayload({ ...config, name: config.name });
  // Las integradas que usan las condiciones (Click Element, Form ID…) se
  // habilitan antes: una condición sobre una integrada apagada nunca se cumple.
  await enableBuiltInVariableTypes(client, property, workspaceId, builtInTypesForTrigger(payload));
  const created = await client.createTrigger(property, workspaceId, payload);
  if (!created.triggerId) {
    throw new AppError('GTM_API_ERROR', unconfirmed('el trigger'));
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
  types: string[]
): Promise<{ enabled: string[]; alreadyEnabled: string[] }> {
  if (types.length === 0)
    throw new AppError('VALIDATION_ERROR', 'Indica al menos una variable integrada para habilitar.');
  const unknown = types.filter((type) => resolveBuiltInVariableType(type) === null);
  if (unknown.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Variables integradas no admitidas: ${unknown.join(', ')}. Usa una de: ${Object.keys(BUILT_IN_VARIABLES).join(', ')}.`
    );
  }
  const resolved = [...new Set(types.map((type) => resolveBuiltInVariableType(type) as string))];
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  return enableBuiltInVariableTypes(client, property, workspaceId, resolved);
}

/**
 * Edita un trigger: los campos del parche pisan los actuales y el resto se
 * conserva. Si cambia el tipo, se descartan los campos que dependen del tipo
 * anterior (filtros de Custom Event, espera de tags, Timer, parámetros de
 * visibilidad o scroll), para no dejar una mezcla que GTM rechace o que nunca
 * dispare. Mismas validaciones que `gtm_create_trigger`.
 */
export async function gtm_update_trigger(
  propertyAlias: string,
  workspaceId: string,
  triggerId: string,
  patch: Partial<TriggerConfig>
): Promise<Trigger> {
  assertManaged(propertyAlias, 'trigger', triggerId);
  assertEventNameFilters(patch);
  assertValidTriggerConfig(patch, 'update');
  const client = getGtmClient();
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
    ...triggerConfigToPayload({ ...patch, ...(patch.name !== undefined ? { name: patch.name } : {}) }),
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
  config: VariableConfig
): Promise<Variable> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const payload = variableConfigToPayload({ ...config, name: config.name });
  assertCustomJavaScriptIsSafe(payload);
  const created = await client.createVariable(property, workspaceId, payload);
  if (!created.variableId) {
    throw new AppError('GTM_API_ERROR', unconfirmed('la variable'));
  }
  await ensureAgentFolder(client, property, workspaceId, { variableId: [created.variableId] });
  await recordAgentEntity(propertyAlias, 'variable', created.variableId);
  return gtmVariableToEntity(created);
}

/**
 * Edita una variable: lo que no llega se conserva. Si cambia el tipo, se descartan los parámetros del anterior.
 * GTM no actualiza las referencias `{{nombre}}`, así que una variable en uso no se renombra.
 */
export async function gtm_update_variable(
  propertyAlias: string,
  workspaceId: string,
  variableId: string,
  patch: Partial<VariableConfig>
): Promise<{ variable: Variable; usedBy: Dependent[] }> {
  assertManaged(propertyAlias, 'variable', variableId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const current = await client.getVariable(property, workspaceId, variableId);
  const content = await readWorkspaceContent(property, workspaceId);
  const usedBy = dependentsOf(content, { type: 'variable', id: variableId });
  if (patch.name !== undefined && patch.name !== current.name) {
    if (usedBy.length > 0)
      throw new AppError(
        'VALIDATION_ERROR',
        `No se cambió nada: GTM no actualiza las referencias {{${current.name}}} al renombrar, y la usa ${usedByText(usedBy)}. Edítala sin cambiar el nombre, o crea otra con el nombre nuevo y cambia esas referencias.`
      );
    if (content.zonesUnread)
      throw new AppError(
        'VALIDATION_ERROR',
        'No se cambió nada: no se pudo comprobar si alguna zona del contenedor usa esta variable, así que no se renombra. Inténtalo de nuevo o edítala sin cambiar el nombre.'
      );
  }
  const base: tagmanager_v2.Schema$Variable = { ...current };
  if (patch.type !== undefined && patch.type !== current.type) delete base.parameter;
  const payload: tagmanager_v2.Schema$Variable = {
    ...base,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.parameter !== undefined ? { parameter: patch.parameter } : {}),
  };
  assertCustomJavaScriptIsSafe(payload);
  const updated = await client.updateVariable(property, workspaceId, variableId, payload);
  return { variable: gtmVariableToEntity(updated), usedBy };
}

/** Tags nativos que dicen por sí solos de qué plataforma son. */
const PLATFORM_OF_TYPE: Partial<Record<string, PlatformId>> = {
  awct: 'google_ads',
  sp: 'google_ads',
  flc: 'floodlight',
  fls: 'floodlight',
};

/** Trigger integrado «Initialization - All Pages». GTM no lo incluye al listar los triggers. */
const INIT_TRIGGER_ID_FALLBACK = '2147479573';

/**
 * Qué bases EXTRA le faltan a la plataforma, según lo que ya hay en el contenedor: si está instalada no se
 * hace nada; si no, se crea. La detección es **por tipo de tag**, así que da igual cómo se llame el tag o
 * quién lo haya creado. Puro a propósito: la decisión se prueba sola.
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
 * Asegura las bases EXTRA de una plataforma (`extraBases` del catálogo): hoy la **Vinculación de
 * conversiones** (`gclidw`) que Ads y Floodlight necesitan. No lleva ID del cliente y una sola sirve para
 * las dos.
 *
 * Se llama al crear cualquier tag de una plataforma que las declare: si ya existe un tag de ese tipo no hace
 * nada; si no existe, lo crea en el trigger de **Inicialización**.
 */
export async function ensurePlatformExtraBases(
  propertyAlias: string,
  workspaceId: string,
  platform: string
): Promise<{ creadas: string[]; existentes: string[] }> {
  const spec = getPlatformSpec(platform);
  if (!spec?.extraBases?.length) return { creadas: [], existentes: [] };

  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const tags = await client.listTags(property, workspaceId);
  const faltantes = missingExtraBases(
    spec,
    tags.map((tag) => String(tag.type ?? ''))
  );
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
    const creado = await gtm_create_tag(propertyAlias, workspaceId, {
      name: extra.nameHint,
      type: String(extra.tagType),
      firingTriggerId,
      parameter: [],
    });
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
  config: TagConfig
): Promise<Tag & { alsoCreated?: string[]; warnings?: string[] }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const type = await resolveTagTypeForWrite(
    propertyAlias,
    workspaceId,
    config.type,
    config.platform,
    config.tagRole,
    config.parameter
  );
  const payload = tagConfigToPayload({ ...config, type, name: config.name });
  assertTagAllowedForTaggingStyles(property, payload);
  assertCustomHtmlIsSafe(payload);
  assertNoFixedPersonalData(payload);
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
  const repeated = await repeatedEventWarnings(client, property, workspaceId, payload);
  const created = await client.createTag(property, workspaceId, payload);
  if (!created.tagId) {
    throw new AppError('GTM_API_ERROR', unconfirmed('el tag'));
  }
  await ensureAgentFolder(client, property, workspaceId, { tagId: [created.tagId] });
  await recordAgentEntity(propertyAlias, 'tag', created.tagId);

  // Ads y Floodlight necesitan «Vinculación de conversiones»: se crea si falta, también si no llegó `platform`.
  const platform = config.platform ?? PLATFORM_OF_TYPE[type];
  if (!platform) return { ...gtmTagToEntity(created), ...(repeated.length > 0 ? { warnings: repeated } : {}) };
  try {
    const { creadas } = await ensurePlatformExtraBases(propertyAlias, workspaceId, platform);
    return {
      ...gtmTagToEntity(created),
      ...(creadas.length > 0 ? { alsoCreated: creadas } : {}),
      ...(repeated.length > 0 ? { warnings: repeated } : {}),
    };
  } catch (error) {
    log.warn({ err: error, propertyAlias, platform }, 'no se pudieron asegurar las bases extra de la plataforma');
    return {
      ...gtmTagToEntity(created),
      warnings: [
        ...repeated,
        'El tag se creó, pero no se pudo comprobar ni crear «Vinculación de conversiones», que esta plataforma necesita. Revísala antes de probar.',
      ],
    };
  }
}

/** Avisa, sin bloquear, si otro tag activo ya registra el mismo evento sobre lo mismo. */
async function repeatedEventWarnings(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  tag: tagmanager_v2.Schema$Tag
): Promise<string[]> {
  const keys = sdkEventKeys(tag);
  if (keys.length === 0) return [];
  const others = (await client.listTags(property, workspaceId)).filter(
    (other) => other.paused !== true && sdkEventKeys(other).some((key) => keys.includes(key))
  );
  if (others.length === 0) return [];
  const names = others
    .slice(0, 5)
    .map((other) => `«${plain(other.name ?? other.tagId ?? '')}»`)
    .join(', ');
  return [
    `Ya registran el mismo evento sobre el mismo elemento y ruta: ${names}. Se contará más de una vez: deja uno solo.`,
  ];
}

/**
 * Registra el tag recién creado o modificado como pendiente, con su qaSpec (interacciones y evento
 * esperado). No ejecuta el QA: lo corre después `gtm_run_qa`.
 *
 * `parameterDescriptions` (opcional, clave = nombre del parámetro del tag): lo completa el modelo, que
 * conoce el tag que acaba de configurar. Nunca pisa una descripción que ya exista.
 *
 * `discoverySessionId` (opcional): el id que devolvió browser_find_element al encontrar el elemento. No
 * bloquea el registro si falta o ya venció, ver gtm/discovery-screenshot.ts.
 */
export async function gtm_register_pending_item(
  propertyAlias: string,
  workspaceId: string,
  entity: EntityRef,
  qaSpec: QASpec,
  parameterDescriptions?: Record<string, string>,
  discoverySessionId?: string,
  requirement?: Pick<PendingItem, 'requirementId' | 'parameterValues'>
): Promise<{ registered: number }> {
  // Valida que la propiedad exista y que la spec corresponda al estilo del
  // evento (un evento nativo se valida por el hit de red, ver tagging-style-qa.ts).
  const property = await getProperty(propertyAlias);
  const styledQaSpec = resolveQaSpecTaggingStyle(property, qaSpec);

  const discoveryScreenshot = await resolveDiscoveryScreenshot(discoverySessionId);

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
  if (heads.length === 0) return { registered: 0 };

  const client = getGtmClient();
  const triggers = await client.listTriggers(property, workspaceId);
  const registrations: Array<{ head: EntityRef; spec: QASpec; isBase: boolean }> = [];
  for (const head of heads) {
    // Reutiliza el qaSpec del tag si ya tiene un item previo (mismo spec
    // del evento que el modelo configuró originalmente). Si no tiene
    // (tag nuevo sin historial), usa el spec provisto como fallback.
    const previous = await getMostRecentPendingItemForEntity(propertyAlias, head.entityId);
    // La prueba que llega es la del tag que cambió; un trigger o una
    // variable compartida no reemplaza la prueba de cada tag que la usa.
    const spec = entity.entityType === 'tag' ? styledQaSpec : (previous?.qaSpec ?? styledQaSpec);
    const tag = await client.getTag(property, workspaceId, head.entityId);
    const template = tag.type?.startsWith('cvt_')
      ? platformOfTemplate(tag.type, await client.listTemplates(property, workspaceId))
      : null;
    const templatePlatform = template && toTrackingPlatform(template);
    const onPageLoad = firesOnPageLoad(tag, triggers);
    assertSpecProvesTag(spec, tag, { onPageLoad, templatePlatform });
    registrations.push({ head, spec, isBase: isBaseTag(tag, { onPageLoad, isKnown: templatePlatform !== null }) });
  }
  // Se registran juntos: una prueba que no sirve no deja la lista a medias.
  for (const { head, spec, isBase } of registrations) {
    await registerPendingItem(propertyAlias, workspaceId, head, spec, parameterDescriptions, discoveryScreenshot, {
      ...requirement,
      isBase,
    });
  }
  return { registered: heads.length };
}

export async function gtm_update_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  patch: Partial<TagConfig>
): Promise<Tag> {
  assertManaged(propertyAlias, 'tag', tagId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  if (isSdkInstallTag(current) && (patch.parameter !== undefined || patch.type !== undefined)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Este tag carga el SDK de tracking: su código solo cambia con gtm_update_tracking_sdk o gtm_migrate_tracking_sdk.'
    );
  }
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
            patch.parameter
          ),
        }
      : patch;
  const merged = mergeTagPatch(current, resolvedPatch);
  assertTagAllowedForTaggingStyles(property, merged);
  // ES5 se exige al código que se escribe. Uno que ya estaba igual se revisa por peligros si cambia cuándo o cómo se ejecuta.
  // El del SDK no llega cambiado hasta aquí.
  const isCodeChanged = htmlCode(merged) !== htmlCode(current);
  const isRunChanged = [patch.type, patch.parameter, patch.firingTriggerId].some((value) => value !== undefined);
  if (isCodeChanged || (isRunChanged && !isSdkInstallTag(current)))
    assertCustomHtmlIsSafe(merged, { es5: isCodeChanged });
  assertNoFixedPersonalData(merged);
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

const htmlCode = (tag: tagmanager_v2.Schema$Tag) =>
  tag.type === 'html' ? (tag.parameter?.find((item) => item.key === 'html')?.value ?? '') : null;

/**
 * Publicación parcial: pausar un tag lo deja presente pero inerte en la versión que se publica, en vez de
 * esperar a que todos los pendientes pasen el QA.
 */
/**
 * `reason` es obligatorio, igual que en `gtm_create_isolated_workspace`: la revisión de cambios muestra por
 * qué quedó en pausa. Se guarda en el registro del plugin, porque GTM no tiene dónde (ver
 * src/gtm/attribution.ts).
 */
export async function gtm_pause_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  reason: string
): Promise<void> {
  assertManaged(propertyAlias, 'tag', tagId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  // El motivo va antes: un tag pausado sin motivo parece pausado por una persona y no se reactiva solo.
  const previous = (await getPauseReasons(propertyAlias, [tagId]))[tagId] ?? null;
  await setPauseReason(propertyAlias, tagId, reason);
  try {
    await client.updateTag(property, workspaceId, tagId, { ...current, paused: true });
  } catch (error) {
    // Un corte puede llegar después del cambio: se quita solo si el tag no quedó en pausa por esta llamada.
    const isPaused = await client.getTag(property, workspaceId, tagId).then(
      (tag) => tag.paused === true,
      () => null
    );
    if (isPaused === false || current.paused === true) await setPauseReason(propertyAlias, tagId, previous);
    throw error;
  }
}

export async function gtm_unpause_tag(propertyAlias: string, workspaceId: string, tagId: string): Promise<void> {
  assertManaged(propertyAlias, 'tag', tagId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const current = await client.getTag(property, workspaceId, tagId);
  await client.updateTag(property, workspaceId, tagId, { ...current, paused: false });
  await setPauseReason(propertyAlias, tagId, null);
}
