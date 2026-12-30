/**
 * Comprobaciones previas a escribir tags y triggers en Tag Manager.
 */
import type { tagmanager_v2 } from 'googleapis';
import { type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { fixedPersonalData } from '../../gtm/personal-data.js';
import { plain } from '../../gtm/sdk-action.js';
import {
  GALLERY_TAG_TYPE_PREFIX,
  GALLERY_TAG_TYPE_SENTINEL,
  assertInstalledGalleryTagType,
  resolveGalleryTagType,
} from '../../gtm/gallery-tag-type.js';
import { getPlatformSpec, PLATFORM_INPUTS, type PlatformId } from '../../gtm/platform-catalog.js';
import { validateCustomHTML, validateCustomJavaScript } from '../../security/validator.js';
import type { TriggerConfig } from '../../gtm/types.js';
import { allowsTaggingStyle } from '../../gtm/tagging-style.js';
import { AppError } from '../../lib/errors.js';
import { toSnakeCase } from '../../browser/datalayer.js';

// --- Creación y edición ---

/**
 * `gtm_create_tag` y `gtm_update_tag` validan siempre un tag `'html'` antes de llamar a GTM, sin depender
 * de que el modelo use `gtm_validate_custom_html`. Es la primera línea de defensa, no la única: la
 * revisión de la persona sigue siendo necesaria.
 */
const LOADS_SDK = /tracking-sdk[^"'\s]*(\.js|@)|__trackingSdkDispatcher/i;

/** El código del parámetro. Repetido, se revisaría uno y GTM podría usar el otro. */
function codeOf(
  entity: { parameter?: ReadonlyArray<{ key?: string | null; value?: string | null }> | null },
  key: string
): string {
  const found = entity.parameter?.filter((item) => item.key?.trim().toLowerCase() === key) ?? [];
  if (found.length > 1 || (found[0] && found[0].key !== key))
    throw new AppError('VALIDATION_ERROR', `El código va una sola vez, en el parámetro «${key}».`);
  return found[0]?.value ?? '';
}

export function assertCustomHtmlIsSafe(
  tag: {
    type?: string | null;
    parameter?: Array<{ key?: string | null; value?: string | null }> | null;
  },
  options: { es5?: boolean } = {}
): void {
  if (tag.type !== 'html') return;
  const html = codeOf(tag, 'html');
  if (LOADS_SDK.test(html)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Este código carga el SDK de tracking. Se instala solo con gtm_ensure_tracking_sdk_installed, que fija su versión y comprueba el archivo.'
    );
  }
  const result = validateCustomHTML(html, options);
  if (!result.valid) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Custom HTML rechazado por el validador: ${[...result.errors, ...result.warnings].join('; ')}`
    );
  }
}

/** Un dato personal escrito en un tag viaja en cada envío y queda a la vista en el contenedor. */
export function assertNoFixedPersonalData(tag: tagmanager_v2.Schema$Tag): void {
  const fields = fixedPersonalData(tag);
  if (fields.length === 0) return;
  throw new AppError(
    'VALIDATION_ERROR',
    `Hay un dato personal escrito como valor fijo en: ${fields.map(plain).join(', ')}. No se guarda en el tag: quítalo o usa un dato que no identifique a nadie.`
  );
}

/** Una variable de JavaScript personalizado ejecuta código en el sitio, igual que un Custom HTML. */
export function assertCustomJavaScriptIsSafe(variable: {
  type?: string | null;
  parameter?: ReadonlyArray<{ key?: string | null; value?: string | null }> | null;
}): void {
  if (variable.type !== 'jsm') return;
  const result = validateCustomJavaScript(codeOf(variable, 'javascript'));
  if (!result.valid) {
    throw new AppError(
      'VALIDATION_ERROR',
      `JavaScript personalizado rechazado por el validador: ${[...result.errors, ...result.warnings].join('; ')}`
    );
  }
}

/**
 * El SDK envía `event_name` en snake_case. Un filtro con otro formato (por
 * ejemplo, el nombre del tag) crea un trigger que nunca se dispara.
 */
export function assertEventNameFilters(config: Pick<TriggerConfig, 'customEventFilter'>): void {
  const invalid = config.customEventFilter?.find(
    (filter) => filter.variable === 'DataLayer - event_name' && filter.equalsValue !== toSnakeCase(filter.equalsValue)
  );
  if (!invalid) return;
  throw new AppError(
    'VALIDATION_ERROR',
    `El filtro de event_name debe usar el nombre del evento en snake_case, por ejemplo "${toSnakeCase(invalid.equalsValue)}", y no "${invalid.equalsValue}".`
  );
}

/**
 * Toda referencia `{{Nombre}}` en los parámetros de un tag tiene que resolver a
 * una variable REAL del workspace (definida por nosotros o integrada habilitada).
 *
 * Por qué se valida antes de escribir: GTM NO falla cuando la variable no
 * existe — deja el texto literal. Por ejemplo, un evento
 * custom de TikTok necesita una constante y el campo `event` la referencia como
 * `{{TikTok - RegistroExitoso}}`; si la constante no se creó, el tag se publica
 * igual y TikTok recibe un evento llamado literalmente "{{TikTok - RegistroExitoso}}".
 */
export async function assertVariableReferencesExist(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  parameters: ReadonlyArray<{ value?: string | null; list?: unknown; map?: unknown }>
): Promise<void> {
  const referenced = new Set<string>();
  const collect = (params: ReadonlyArray<{ value?: string | null; list?: unknown; map?: unknown }>): void => {
    for (const parameter of params) {
      for (const match of (parameter.value ?? '').matchAll(/\{\{([^{}]+)\}\}/g)) {
        referenced.add(match[1].trim());
      }
      if (Array.isArray(parameter.list)) collect(parameter.list);
      if (Array.isArray(parameter.map)) collect(parameter.map);
    }
  };
  collect(parameters);
  if (referenced.size === 0) return;

  // Los TAGs entran como nombres válidos además de las variables: GTM usa la
  // MISMA sintaxis `{{Nombre}}` para referenciar un tag en algunos campos (por
  // ejemplo el "Configuration tag" de un tag de evento de GA4) — sin esto, una
  // referencia legítima a la config del Google Tag se rechazaba como si fuera
  // una variable inexistente.
  const [variables, builtIns, tags] = await Promise.all([
    client.listVariables(property, workspaceId),
    client.listBuiltInVariables(property, workspaceId),
    client.listTags(property, workspaceId),
  ]);
  const available = new Set(
    [
      ...variables.map((variable) => variable.name),
      ...builtIns.map((variable) => variable.name),
      ...tags.map((tag) => tag.name),
    ].filter((name): name is string => Boolean(name))
  );
  const missing = [...referenced].filter((name) => !available.has(name));
  if (missing.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El tag referencia variables que no existen en este workspace: ${missing.join(', ')}. GTM no falla por eso: manda el texto literal. Crea la variable antes (una constante para un nombre de evento custom va con gtm_create_variable, type 'c'; una integrada como Click Text o Form ID se habilita con gtm_enable_built_in_variables), o quita la referencia.`
    );
  }
}

/**
 * El `type` real de un tag de **plantilla de galería** no lo puede escribir el
 * modelo: es `cvt_<galleryTemplateId>`, un id que GTM genera al instalar la
 * plantilla (ver `gtm/gallery-tag-type.ts`). El modelo manda el sentinel
 * `'gallery'` + `platform` y esto lo traduce a la plantilla oficial realmente
 * instalada, instalándola si falta. Un `cvt_...` explícito se valida contra las
 * plantillas instaladas en vez de aceptarlo a ciegas.
 */
export async function resolveTagTypeForWrite(
  propertyAlias: string,
  workspaceId: string,
  type: string | undefined,
  platform: string | undefined,
  tagRole: 'base' | 'event' | undefined,
  parameter?: ReadonlyArray<{ key?: string; value?: unknown }>
): Promise<string> {
  // El modelo puede mandar solo `platform`, porque la plataforma del catálogo define el tipo de tag.
  const resolved = type ?? typeFromPlatform(platform, tagRole);
  if (!resolved) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Un tag necesita `type` (un tipo real de GTM o "gallery") o `platform` para resolverlo desde el catálogo.'
    );
  }
  if (resolved === GALLERY_TAG_TYPE_SENTINEL) {
    if (!platform) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Un tag de plantilla de galería (type "gallery") necesita `platform`: de ahí sale la plantilla oficial instalada que define el type real.'
      );
    }
    return resolveGalleryTagType(
      propertyAlias,
      workspaceId,
      platform,
      tagRole,
      accountIdFromParams(platform, parameter)
    );
  }
  if (resolved.startsWith(GALLERY_TAG_TYPE_PREFIX)) {
    await assertInstalledGalleryTagType(propertyAlias, workspaceId, resolved);
  }
  return resolved;
}

/**
 * Tipo de tag que le corresponde a una plataforma del catálogo: el sentinel de
 * galería para las que usan plantilla oficial, o el tipo nativo (`awct`, `fls`,
 * `baut`, `googtag`/`gaawe`). Cuando la plataforma tiene varios tipos de evento
 * (Floodlight: `flc` de contador y `fls` de ventas) devuelve el primero, y el
 * agente puede precisarlo con `type`.
 */
function typeFromPlatform(platform: string | undefined, tagRole: 'base' | 'event' | undefined): string | undefined {
  if (!platform) return undefined;
  const spec = getPlatformSpec(platform);
  if (!spec) return undefined;
  const entrada = (tagRole ?? 'event') === 'base' ? (spec.base ?? null) : (spec.events?.[0] ?? spec.base ?? null);
  const tipo = entrada?.tagType ?? null;
  if (tipo) return tipo;
  // Plataformas cuya base (o evento) usan la plantilla de galería GENERAL (`spec.gallery`, con
  // `base: null`): el tipo es el sentinel de galería, que `resolveTagTypeForWrite` resuelve contra la
  // plantilla instalada.
  if (spec.gallery || spec.base?.gallery) return GALLERY_TAG_TYPE_SENTINEL;
  return undefined;
}

/**
 * ID de cuenta o píxel que el tag va a usar, tomado de sus propios parámetros.
 *
 * Una propiedad puede tener **varias conexiones de la misma plataforma** (dos píxeles de Meta), así que el
 * consentimiento se valida contra el ID real del tag. Las claves candidatas salen del catálogo
 * (`PLATFORM_INPUTS`, las que no son `forEvents`): es el ID que la persona dio al conectar la plataforma.
 */
export function accountIdFromParams(
  platform: string | undefined,
  parameter?: ReadonlyArray<{ key?: string; value?: unknown }>
): string | undefined {
  if (!platform || !parameter?.length) return undefined;
  const entradas = PLATFORM_INPUTS[platform as PlatformId] ?? [];
  for (const entrada of entradas) {
    if (entrada.forEvents) continue;
    const valor = parameter.find((parametro) => parametro.key === entrada.key)?.value;
    if (typeof valor === 'string' && valor.trim()) return valor.trim();
  }
  return undefined;
}

/**
 * Una propiedad que solo admite el estilo nativo nunca recibe Custom HTML: ahí
 * el evento es el tag de la plataforma disparado por un trigger de GTM
 * (ver gtm/tagging-style.ts). Con el estilo `sdk` admitido, el Custom HTML
 * sigue pasando por `assertCustomHtmlIsSafe` como siempre.
 */
export function assertTagAllowedForTaggingStyles(
  property: Pick<GtmPropertyRecord, 'taggingStyles'>,
  tag: { type?: string | null }
): void {
  if (tag.type !== 'html' || allowsTaggingStyle(property, 'sdk')) return;
  throw new AppError(
    'VALIDATION_ERROR',
    'Esta propiedad admite solo el estilo nativo de GTM: no se crean tags Custom HTML. Crea el tag de la plataforma (por ejemplo un evento de GA4, type gaawe) y dispáralo con un trigger nativo.'
  );
}
