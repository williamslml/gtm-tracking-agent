/**
 * Resolución del `type` de un tag de **plantilla de galería** (Meta, TikTok, Clarity, LinkedIn).
 *
 * Una plataforma nativa tiene un type fijo (`gaawe`, `awct`, `baut`, `html`), pero el tag de una plantilla
 * usa `cvt_<galleryTemplateId>`. Ese id lo genera GTM y **no se puede conocer de antemano**, así que lo
 * resuelve el servidor contra la plantilla instalada:
 *
 * 1. El catálogo marca esos tags con el sentinel `tagType: 'gallery'` (`PLATFORM_CATALOG`), y el modelo
 *    manda `type: 'gallery'` con `platform: '<id>'`.
 * 2. `gtm_create_tag` y `gtm_update_tag` llaman a `resolveGalleryTagType` con esa plataforma.
 * 3. Se busca la plantilla en el workspace por `owner`/`repository`, nunca por nombre, y si falta se
 *    instala. Las coordenadas vienen del consentimiento registrado al conectar la plataforma.
 *
 * Falla cerrado sin plataforma, sin consentimiento, sin coordenadas de galería o si GTM no devuelve el
 * `galleryTemplateId`.
 */
import { AppError } from '../lib/errors.js';
import { recordAgentEntity } from './attribution.js';
import {
  baseHasOwnGalleryTemplate,
  galleryRefFor,
  galleryTemplateTagType,
  getPlatformSpec,
  PLATFORM_CATALOG,
  platformNeedsGalleryTemplate,
} from './platform-catalog.js';
import { assertPlatformConsent, recordGalleryTemplateId } from './platform-consents.js';
import { assertPinnedRevision, installGalleryTemplate, listContainerTemplates } from './template-install.js';

/** Sentinel que el modelo manda en `type` (es el valor que ya usa el catálogo). */
export const GALLERY_TAG_TYPE_SENTINEL = 'gallery';

/** Prefijo del type real de un tag de plantilla de galería. */
export const GALLERY_TAG_TYPE_PREFIX = 'cvt_';

/**
 * Para qué parte de la plataforma se está creando el tag. Importa cuando la
 * base y los eventos usan plantillas distintas (hoy X y TikTok; en este, la base es la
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
  role?: GalleryTagRole,
  /**
   * ID de la cuenta o del píxel que va a usar el tag. Con VARIAS conexiones de la misma plataforma (por
   * ejemplo, dos píxeles de Meta), el consentimiento se valida contra ESE ID.
   */
  platformId?: string | null
): Promise<string> {
  const spec = getPlatformSpec(platform);
  if (!spec) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La plataforma "${platform}" no existe en el catálogo. Usa gtm_get_platform_status para ver las disponibles.`
    );
  }
  if (!platformNeedsGalleryTemplate(spec)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La plataforma "${platform}" no usa plantilla de galería: su tag lleva un type nativo (${spec.base?.tagType ?? spec.events[0]?.tagType ?? 'desconocido'}), no el sentinel "gallery".`
    );
  }
  // Base y eventos con plantillas distintas (hoy solo TikTok): sin el rol no se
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
  // que solo se usa como criterio de detección cuando la plataforma tiene UNA
  // plantilla para todo (Meta/Clarity/LinkedIn). En TikTok, cuya base y eventos
  // usan plantillas distintas, un solo id apuntaría a la plantilla equivocada
  // (bug que este mismo test detectó) — ahí se detecta por owner/repository.
  const singleTemplate = !baseHasOwnGalleryTemplate(spec);
  const storedGalleryTemplateId = singleTemplate ? (consent.galleryTemplateId ?? null) : null;

  // Idempotente: detecta (primero por galleryTemplateId guardado, si lo hay) y
  // solo importa si falta.
  const installed = await installGalleryTemplate(propertyAlias, workspaceId, {
    owner,
    repository,
    sha: ref?.sha,
    ...(storedGalleryTemplateId ? { galleryTemplateId: storedGalleryTemplateId } : {}),
  });
  if (!installed.alreadyExisted) {
    // Mismo criterio que gtm_ensure_template_installed: una plantilla que
    // instalamos queda trazada como entidad gestionada por el agente.
    await recordAgentEntity(propertyAlias, 'template', installed.template.templateId);
  }
  const galleryTemplateId = installed.template.galleryTemplateId;
  if (!galleryTemplateId) {
    throw new AppError(
      'GTM_API_ERROR',
      `Google Tag Manager no dijo cuál es la plantilla instalada de "${platform}", así que no se creó el tag. Repite el pedido.`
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
  tagType: string
): Promise<void> {
  const templates = await listContainerTemplates(propertyAlias, workspaceId);
  const installed = templates.find(
    (template) => template.galleryTemplateId && galleryTemplateTagType(template.galleryTemplateId) === tagType
  );
  if (!installed) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El type "${tagType}" no corresponde a ninguna plantilla de galería instalada en este workspace. Usa type: "${GALLERY_TAG_TYPE_SENTINEL}" + platform, y el servidor lo resuelve.`
    );
  }
  const pinned = PLATFORM_CATALOG.flatMap((spec) => [spec.base?.gallery, spec.gallery]).find(
    (ref) =>
      ref?.sha &&
      ref.owner.toLowerCase() === installed.galleryOwner?.toLowerCase() &&
      ref.repository.toLowerCase() === installed.galleryRepository?.toLowerCase()
  );
  assertPinnedRevision(installed, pinned?.sha);
}
