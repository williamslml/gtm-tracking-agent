/**
 * Catálogo de plataformas de destino.
 *
 * Es la única fuente de verdad de **qué tag** crea cada plataforma, **qué base necesita**, **qué IDs** hay
 * que pedirle a la persona y **cómo detectar** si ya está instalada. Las referencias de las skills y la
 * detección (`gtm_get_platform_status`) salen de aquí.
 *
 * Reglas que refleja:
 * - **Una base por plataforma, cada una con su ID** (no un Google Tag con tres destinos): GA4 `G-`,
 *   Google Ads `AW-`, Floodlight `DC-`.
 * - **Vinculación de conversiones** (`gclidw`): una por contenedor, asegurada cuando la plataforma es Ads
 *   o Floodlight. Google dice que con un Google Tag en todas las páginas no haría falta
 *   (`support.google.com/tagmanager/answer/7549390`); se crea igual, a propósito.
 * - **Base obligatoria u opcional según plataforma**: Meta, TikTok y Bing la necesitan para que sus
 *   eventos funcionen; Clarity es solo base, sin eventos; GA4, Ads y Floodlight tienen base propia.
 * - Plantillas de terceros: las **de la galería** (`kind: 'gallery'`). El `owner`/`repository` lo verifica
 *   el propio import (`galleryReference`).
 */

export {
  type PlatformQualityParam,
  type PlatformQualitySpec,
  PLATFORM_QUALITY_PARAMS,
  buildPlatformQuestionGuide,
} from './platform-catalog/quality.js';
export { PLATFORM_NATIVE_EVENTS } from './platform-catalog/native-events.js';
export { type PlatformInputKey, type PlatformInput, PLATFORM_INPUTS } from './platform-catalog/inputs.js';
export {
  type EventNaming,
  type PlatformNaming,
  PLATFORM_NAMING,
  toSnakeCaseEventName,
  toPascalCaseEventName,
  toPlatformEventName,
  type EventNameMode,
  PLATFORM_EVENT_NAME_MODE,
  buildCustomEventVariableName,
  describeEventNameMode,
} from './platform-catalog/naming.js';
export {
  type PlatformId,
  type BaseRequirement,
  type GalleryRef,
  type PlatformBaseSpec,
  type PlatformEventSpec,
  type PlatformSpec,
  TIKTOK_BASE_GALLERY_SHA,
  PLATFORM_CATALOG,
  SUPPORTED_PLATFORMS,
  getPlatformSpec,
  platformNeedsGalleryTemplate,
  galleryTemplateTagType,
  galleryRefFor,
  baseHasOwnGalleryTemplate,
} from './platform-catalog/catalog.js';
