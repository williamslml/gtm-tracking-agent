/**
 * Comprobaciones previas a escribir etiquetas y activadores en Tag Manager.
 */
import { type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { GALLERY_TAG_TYPE_PREFIX, GALLERY_TAG_TYPE_SENTINEL, assertInstalledGalleryTagType, resolveGalleryTagType } from '../../gtm/gallery-tag-type.js';
import { getPlatformSpec, PLATFORM_INPUTS, type PlatformId } from '../../gtm/platform-catalog.js';
import { validateCustomHTML } from '../../security/validator.js';
import type { TriggerConfig } from '../../gtm/types.js';
import { allowsTaggingStyle } from '../../gtm/tagging-style.js';
import { AppError } from '../../lib/errors.js';
import { toSnakeCase } from '../../browser/datalayer.js';

// --- Creación y edición ---

/**
 * Gap real (auditoría del sweep "no dejarle nada al criterio del modelo"):
 * `gtm_validate_custom_html` existía como tool aparte, pero llamarla antes
 * de crear/editar un tag `html` quedaba 100% a discreción del modelo — nada
 * bloqueaba crear un Custom HTML peligroso directo. Ahora `gtm_create_tag`/
 * `gtm_update_tag` validan internamente cualquier tag de tipo `'html'`
 * (mismo criterio que usa `apps/backend/src/approval/diff.ts` para
 * identificar el parámetro `html` de un tag), y rechazan con AppError antes
 * de llamar a la API de GTM si no pasa — sigue siendo "primera línea de
 * defensa, no la única" (SECURITY.md), la aprobación humana no cambia.
 */
export function assertCustomHtmlIsSafe(tag: {
  type?: string | null;
  parameter?: Array<{ key?: string | null; value?: string | null }> | null;
}): void {
  if (tag.type !== 'html') return;
  const html = tag.parameter?.find((p) => p.key === 'html')?.value ?? '';
  const result = validateCustomHTML(html);
  if (!result.valid) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Custom HTML rechazado por el validador: ${[...result.errors, ...result.warnings].join('; ')}`
    );
  }
}

/**
 * El SDK envía `event_name` en snake_case. Un filtro con otro formato (por
 * ejemplo, el nombre del tag) crea un activador que nunca se dispara.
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
 * existe — deja el texto literal. El caso real que esto cierra: un evento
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
  credential?: ResolvedGtmCredential,
  parameter?: ReadonlyArray<{ key?: string; value?: unknown }>
): Promise<string> {
  // El agente puede mandar sólo `platform` (es lo natural: la plataforma del
  // catálogo define el tipo de tag). Antes eso explotaba con `Cannot read
  // properties of undefined (reading 'startsWith')` si el caller no pasaba
  // `type` — y el alta de destino del chat pasa justamente por acá (bug real,
  // encontrado el 2026-09-19 creando tags de LinkedIn/Ads/Floodlight por producto).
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
      credential,
      tagRole,
      accountIdFromParams(platform, parameter)
    );
  }
  if (resolved.startsWith(GALLERY_TAG_TYPE_PREFIX)) {
    await assertInstalledGalleryTagType(propertyAlias, workspaceId, resolved, credential);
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
  // Plataformas cuya base (o evento) usan la plantilla de galería GENERAL
  // (`spec.gallery`, con `base: null`): el tipo es el sentinel de galería, que
  // `resolveTagTypeForWrite` resuelve contra la plantilla instalada. Sin este
  // fallback, crear la base de X/Twitter Ads por `platform` fallaba con
  // "necesita `type` o `platform`" (bug real, 2026-09-19).
  if (spec.gallery || spec.base?.gallery) return GALLERY_TAG_TYPE_SENTINEL;
  return undefined;
}

/**
 * ID de cuenta/píxel que el tag va a usar, tomado de sus propios parámetros.
 *
 * Una propiedad puede tener **varias conexiones de la misma plataforma** (dos
 * píxeles de Meta, GA4 - Tienda y GA4 - Blog…), así que el consentimiento se
 * valida contra el ID real del tag y no contra "alguna conexión de la plataforma"
 * (pedido explícito del usuario, 2026-09-19). Las claves candidatas salen del
 * catálogo (`PLATFORM_INPUTS`, las que no son `forEvents`): es exactamente el ID
 * que se le pidió al humano al registrar la conexión.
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
 * el evento es la etiqueta de la plataforma disparada por un activador de GTM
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
    'Esta propiedad etiqueta solo con el estilo nativo de GTM: no se crean etiquetas Custom HTML. Crea la etiqueta de la plataforma (por ejemplo un evento de GA4, type gaawe) y dispárala con un activador nativo.'
  );
}
