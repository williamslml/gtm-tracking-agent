/**
 * Catálogo de plataformas de destino (ver ARCHITECTURE.md 12.8).
 *
 * Es la única fuente de verdad de **qué tag** crea cada plataforma, **qué base
 * necesita**, **qué IDs** hay que pedirle al humano y **cómo detectar** si ya
 * está instalada. El prompt del chat y la detección (`gtm_get_platform_status`)
 * leen de acá; nunca al revés.
 *
 * Reglas que refleja:
 * - **Una base por plataforma, cada una con su ID** (no un Google Tag con tres
 *   destinos): GA4 `G-`, Google Ads `AW-`, Floodlight `DC-`.
 * - **Conversion Linker** (`gclidw`): uno por contenedor, asegurado cuando la
 *   plataforma es Ads o Floodlight y hay tags de conversión. Decisión explícita
 *   del usuario — la doc de Google dice que con un Google Tag en todas las
 *   páginas no haría falta (`support.google.com/tagmanager/answer/7549390`).
 * - **Base obligatoria u opcional según plataforma**: Meta/TikTok/Bing la
 *   necesitan para que sus eventos funcionen; Clarity es sólo base, sin
 *   eventos; GA4/Ads/Floodlight tienen base propia.
 * - Plantillas de terceros: **oficiales de la galería** (`kind: 'gallery'`).
 *   El `owner`/`repository` NO se inventa acá: se resuelve al instalar (galería)
 *   y lo verifica el propio import (`galleryReference`).
 */

export { type PlatformQualityParam, type PlatformQualitySpec, PLATFORM_QUALITY_PARAMS, buildPlatformQuestionGuide } from './platform-catalog/quality.js';
export { PLATFORM_NATIVE_EVENTS } from './platform-catalog/native-events.js';
export { type PlatformInputKey, type PlatformInput, PLATFORM_INPUTS } from './platform-catalog/inputs.js';
export { type EventNaming, type PlatformNaming, PLATFORM_NAMING, toSnakeCaseEventName, toPascalCaseEventName, toPlatformEventName, type EventNameMode, PLATFORM_EVENT_NAME_MODE, buildCustomEventVariableName, describeEventNameMode } from './platform-catalog/naming.js';
export { type PlatformId, type BaseRequirement, type GalleryRef, type PlatformBaseSpec, type PlatformEventSpec, type PlatformSpec, TIKTOK_BASE_GALLERY_SHA, PLATFORM_CATALOG, SUPPORTED_PLATFORMS, getPlatformSpec, platformNeedsGalleryTemplate, galleryTemplateTagType, galleryRefFor, baseHasOwnGalleryTemplate } from './platform-catalog/catalog.js';

