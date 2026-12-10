/**
 * Resolución del `type` de un tag de **plantilla de galería** (Meta, TikTok,
 * Clarity, LinkedIn) — ver ARCHITECTURE.md 12.8.
 *
 * El problema real: una plataforma nativa tiene un type fijo y conocido
 * (`gaawe`, `awct`, `baut`, `html`), pero el tag de una plantilla de galería
 * usa `cvt_<galleryTemplateId>` (verificado contra exports reales: el tag de
 * Meta Pixel es `cvt_5RM3Q`, el de LinkedIn InsightTag 2.0 `cvt_TB7ZX`). Ese id
 * lo genera GTM en la primera sincronización de la plantilla y **no se puede
 * conocer de antemano**, así que el modelo no puede escribirlo: lo resuelve el
 * backend contra la plantilla realmente instalada.
 *
 * Cómo entra acá (el modelo nunca ve el `cvt_`):
 *
 * 1. El catálogo marca esos tags con el sentinel `tagType: 'gallery'`
 *    (`PLATFORM_CATALOG`), y el prompt del chat le indica al modelo mandar
 *    `type: 'gallery'` + `platform: '<id>'` al crear el tag.
 * 2. `gtm_create_tag`/`gtm_update_tag` llaman a `resolveGalleryTagType` con esa
 *    plataforma cuando el type es el sentinel.
 * 3. Se busca la plantilla oficial en el workspace por `owner`/`repository`
 *    (nunca por nombre) y, si falta, se instala — idempotente. Las coordenadas
 *    vienen del consentimiento que quedó registrado al agregar la plataforma en
 *    el panel de Plataformas: no se piden de nuevo ni se inventan.
 *
 * Falla cerrado en todos los bordes: sin plataforma, sin consentimiento, sin
 * coordenadas de galería, o si GTM no devuelve el `galleryTemplateId`.
 */
import { AppError } from '../lib/errors.js';
import { recordAgentEntity } from './attribution.js';
import type { ResolvedGtmCredential } from './credentials.js';
import {
  baseHasOwnGalleryTemplate,
  galleryRefFor,
  galleryTemplateTagType,
  getPlatformSpec,
  platformNeedsGalleryTemplate,
} from './platform-catalog.js';
import { assertPlatformConsent, recordGalleryTemplateId } from './platform-consents.js';
import { installGalleryTemplate, listContainerTemplates } from './template-install.js';

/** Sentinel que el modelo manda en `type` (es el valor que ya usa el catálogo). */
export const GALLERY_TAG_TYPE_SENTINEL = 'gallery';

/** Prefijo del type real de un tag de plantilla de galería. */
export const GALLERY_TAG_TYPE_PREFIX = 'cvt_';

/**
 * Para qué parte de la plataforma se está creando el tag. Importa cuando la
 * base y los eventos usan plantillas distintas (hoy sólo TikTok: la base es la
 * de `luratic`, los eventos la oficial de `tiktok`).
 */
export type GalleryTagRole = 'base' | 'event';

/**
 * Type real de un tag de galería, resolviendo la plantilla que corresponde
 * (la de la base o la de los eventos) y instalándola si falta, con el
 * consentimiento ya registrado.
 */
export async function resolveGalleryTagType(
  propertyAlias: string,
  workspaceId: string,
  platform: string,
  credential?: ResolvedGtmCredential,
  role?: GalleryTagRole,
  /**
   * ID de la cuenta/píxel que va a usar el tag. Importa cuando la propiedad tiene
   * VARIAS conexiones de la misma plataforma (ej. dos píxeles de Meta): el
   * consentimiento se valida contra ESE ID, no contra "alguna conexión de la
   * plataforma" (pedido explícito del usuario, 2026-09-19).
   */
  platformId?: string | null
): Promise<string> {
  const spec = getPlatformSpec(platform);
  if (!spec) {
    throw new AppError('VALIDATION_ERROR', `Plataforma desconocida: "${platform}". Ver PLATFORM_CATALOG.`);
  }
  if (!platformNeedsGalleryTemplate(spec)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La plataforma "${platform}" no usa plantilla de galería: su tag lleva un type nativo (${spec.base?.tagType ?? spec.events[0]?.tagType ?? 'desconocido'}), no el sentinel "gallery".`
    );
  }
  // Base y eventos con plantillas distintas (hoy sólo TikTok): sin el rol no se
  // puede saber cuál resolver, y elegir una por defecto instalaría/crearía el
  // tag con la plantilla equivocada en silencio.
  if (!role && baseHasOwnGalleryTemplate(spec)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${platform}" usa una plantilla de galería distinta para la base y para los eventos: manda tagRole: 'base' si el tag es la base de la plataforma, o 'event' si es un evento.`
    );
  }
  const effectiveRole: GalleryTagRole = role ?? 'event';
  if (effectiveRole === 'base' && spec.base?.kind !== 'gallery') {
    throw new AppError(
      'VALIDATION_ERROR',
      `La base de "${platform}" no es una plantilla de galería (kind: "${spec.base?.kind ?? 'sin base'}"): no hay type de galería que resolver para la base.`
    );
  }

  const consent = await assertPlatformConsent(propertyAlias, platform, platformId);
  const ref = galleryRefFor(spec, effectiveRole);
  const owner = ref?.owner ?? consent.galleryOwner ?? '';
  const repository = ref?.repository ?? consent.galleryRepository ?? '';
  if (!owner || !repository) {
    throw new AppError(
      'VALIDATION_ERROR',
      `Falta el owner/repository de la plantilla oficial de "${platform}". No se adivinan: se guardan con la integración al instalarla la primera vez.`
    );
  }

  // `galleryTemplateId` guardado en la conexión: es UN solo id por conexión, así
  // que sólo se usa como criterio de detección cuando la plataforma tiene UNA
  // plantilla para todo (Meta/Clarity/LinkedIn). En TikTok, cuya base y eventos
  // usan plantillas distintas, un solo id apuntaría a la plantilla equivocada
  // (bug que este mismo test detectó) — ahí se detecta por owner/repository.
  const singleTemplate = !baseHasOwnGalleryTemplate(spec);
  const storedGalleryTemplateId = singleTemplate ? (consent.galleryTemplateId ?? null) : null;

  // Idempotente: detecta (primero por galleryTemplateId guardado, si lo hay) y
  // solo importa si falta.
  const installed = await installGalleryTemplate(
    propertyAlias,
    workspaceId,
    {
      owner,
      repository,
      sha: ref?.sha,
      ...(storedGalleryTemplateId ? { galleryTemplateId: storedGalleryTemplateId } : {}),
    },
    credential
  );
  if (!installed.alreadyExisted) {
    // Mismo criterio que gtm_ensure_template_installed: una plantilla que
    // instalamos queda trazada como entidad gestionada por el agente.
    await recordAgentEntity(propertyAlias, 'template', installed.template.templateId);
  }
  const galleryTemplateId = installed.template.galleryTemplateId;
  if (!galleryTemplateId) {
    throw new AppError(
      'GTM_API_ERROR',
      `GTM no devolvió el galleryTemplateId de la plantilla de "${platform}". No se puede armar el type del tag sin adivinarlo.`
    );
  }
  // Se guarda en la conexión: la próxima detección no depende de owner/repository.
  if (singleTemplate && consent.galleryTemplateId !== galleryTemplateId) {
    await recordGalleryTemplateId(propertyAlias, platform, galleryTemplateId);
  }
  return galleryTemplateTagType(galleryTemplateId);
}

/**
 * Valida un `cvt_...` que vino del modelo, en vez de aceptarlo a ciegas: tiene
 * que corresponder a una plantilla de galería **realmente instalada** en el
 * workspace. El camino normal es el sentinel (arriba), así que esto es una red
 * de seguridad contra un id inventado — GTM rechazaría el tag con un error
 * crudo, y así el error dice qué pasó.
 */
export async function assertInstalledGalleryTagType(
  propertyAlias: string,
  workspaceId: string,
  tagType: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const templates = await listContainerTemplates(propertyAlias, workspaceId, credential);
  const installedTypes = templates
    .map((template) => template.galleryTemplateId)
    .filter((id): id is string => Boolean(id))
    .map(galleryTemplateTagType);
  if (!installedTypes.includes(tagType)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El type "${tagType}" no corresponde a ninguna plantilla de galería instalada en este workspace. Usa type: "${GALLERY_TAG_TYPE_SENTINEL}" + platform, y el backend lo resuelve.`
    );
  }
}
