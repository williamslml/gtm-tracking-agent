/**
 * Especificación de cada plataforma de destino: base, eventos, plantillas de galería y su detección.
 */


export type PlatformId =
  | 'ga4'
  | 'google_ads'
  | 'floodlight'
  | 'meta'
  | 'tiktok'
  | 'bing'
  | 'clarity'
  | 'linkedin'
  /**
   * X/Twitter Ads: plataforma de **destino** además de tener detección por red
   * (`tracking/providers/linkedin-x.ts`). Usa DOS plantillas oficiales del vendor
   * (base + eventos), ver más abajo en el catálogo.
   */
  | 'x_ads'
  /**
   * "Otra plataforma" (Custom HTML): el usuario elige esta opción y el agente
   * le **pide por chat el nombre de la plataforma y el script** (nunca los
   * inventa), y crea un tag de Custom HTML con el snippet oficial. No tiene
   * base fija ni eventos nativos: todo depende del snippet que dé el usuario.
   */
  | 'custom';

/** Qué tan obligatoria es la etiqueta base para que los eventos de esa plataforma funcionen. */
export type BaseRequirement = 'always' | 'recommended' | 'none';

/** Referencia a una plantilla de la galería (owner + repository, nunca por nombre). */
export interface GalleryRef {
  owner: string;
  repository: string;
  /**
   * Revisión EXACTA de la galería. Se fija cuando la plantilla es de un tercero
   * comunitario (ver TikTok) para no tomar en silencio una revisión nueva: se
   * revisó esa versión puntual. Si se omite, GTM instala la última.
   */
  sha?: string;
}

export interface PlatformBaseSpec {
  requirement: BaseRequirement;
  /** Tipo de tag nativo (`googtag`/`gclidw`) o `null` cuando lo define la plantilla instalada. */
  tagType: string | null;
  kind: 'native' | 'gallery' | 'custom-html';
  /**
   * Plantilla de galería PROPIA de la base, cuando no es la misma que la de
   * los eventos (hoy solo TikTok: la base es la plantilla de `luratic` y los
   * eventos la oficial de `tiktok`). Si falta, la base usa `PlatformSpec.gallery`.
   */
  gallery?: GalleryRef;
  /**
   * Trigger con el que se dispara la base: **siempre `INIT`** (la "Inicialización
   * – Todas las páginas" de GTM), que es global y corre ANTES que cualquier otro
   * trigger (corrección del usuario, 2026-09-19). Las bases tienen que quedar
   * inicializadas en todas las páginas antes de que disparen los eventos.
   *
   * **Excepción que sí pide el usuario**: desde el chat puede especificar dónde
   * instalar la etiqueta o qué ruta usar ("solo en /checkout"). En ese caso la
   * base se acota a esa ruta con un trigger de Page Path en vez de Inicialización.
   * Si no dice nada, se entiende **global**.
   */
  triggerType: 'INIT';
  /** Qué ID se le pide al humano (`G-`, `AW-`, `DC-`, pixel, UET, project id, partner id). */
  idKind: 'measurement' | 'ads' | 'floodlight' | 'pixel' | 'uet' | 'project' | 'partner' | null;
  /** Nombre con el que se crea (el backend le agrega el prefijo `[Agent] `). */
  nameHint: string;
}

export interface PlatformEventSpec {
  /** Solo para las plataformas que usan un tag global (GA4, Ads remarketing). */
  nameHint: string;
  tagType: string;
  trigger: 'CUSTOM_EVENT_GLOBAL' | 'CUSTOM_EVENT_PER_EVENT';
}

export interface PlatformSpec {
  id: PlatformId;
  label: string;
  /** Plantilla oficial de la galería (sólo `kind: 'gallery'`). Para la base puede haber otra, ver `PlatformBaseSpec.gallery`. */
  gallery?: GalleryRef;
  base: PlatformBaseSpec | null;
  /**
   * Bases ADICIONALES obligatorias además de `base` (pedido explícito del usuario,
   * 2026-09-19): desde que Google unificó todo bajo la **Etiqueta de Google**
   * (`googtag`), Google Ads y Floodlight necesitan DOS bases — la Etiqueta de
   * Google configurada con su ID (`AW-`/`DC-`) **y** la Vinculación de
   * conversiones (`gclidw`) en todas las páginas, que guarda el `gclid` en una
   * cookie de primera parte para no perder la atribución con los bloqueadores de
   * cookies (Safari). Una sola Vinculación de conversiones sirve para las dos
   * plataformas, así que sólo se crea una y se comparte.
   */
  extraBases?: PlatformBaseSpec[];
  events: PlatformEventSpec[];
  /** ¿Los parámetros del evento se le pasan con variables `DataLayer - x`? */
  usesDataLayerVariables: boolean;
  /** Fuente de la investigación (queda documentada, no se inventa nada). */
  sourceUrl: string;
}

/**
 * Revisión revisada de la plantilla de base de TikTok (`luratic/TikTok`).
 *
 * Se fija a propósito: es la única plantilla de tercero comunitario que
 * instalamos (ver SECURITY.md §24). El `.tpl` de esa revisión se revisó a mano
 * (cuerpo = un solo `injectScript` al CDN de TikTok, permiso acotado a
 * `analytics.tiktok.com`). Al fijar el `sha`, una publicación nueva del autor
 * NO se toma en silencio: actualizarla es un cambio explícito acá.
 *
 * `undefined` = todavía sin fijar: GTM instala la última y el `sha` que
 * devuelve se escribe acá (nunca se adivina).
 *
 * Fijado el 2026-09-18 contra GTM real: instalada en el workspace 36 del
 * contenedor `100000001` con la credencial del agente (sin `publish`), GTM
 * devolvió `galleryReference.version = 3f36477a6d26567ac8f04017db507b09ececaa34`
 * y `galleryTemplateId = 5TN5N`.
 */
export const TIKTOK_BASE_GALLERY_SHA: string | undefined = '3f36477a6d26567ac8f04017db507b09ececaa34';

export const PLATFORM_CATALOG: PlatformSpec[] = [
  {
    id: 'ga4',
    label: 'Google Analytics 4',
    base: {
      requirement: 'recommended',
      tagType: 'googtag',
      kind: 'native',
      triggerType: 'INIT',
      idKind: 'measurement',
      nameHint: 'GA4 - Base',
    },
    events: [{ nameHint: 'GA4 - Custom - Global', tagType: 'gaawe', trigger: 'CUSTOM_EVENT_GLOBAL' }],
    usesDataLayerVariables: true,
    sourceUrl: 'support.google.com/tagmanager/answer/12131703',
  },
  {
    id: 'google_ads',
    label: 'Google Ads',
    base: {
      requirement: 'always',
      tagType: 'googtag',
      kind: 'native',
      triggerType: 'INIT',
      idKind: 'ads',
      nameHint: 'Ads - Base',
    },
    extraBases: [
      {
        // Vinculación de conversiones: obligatoria, global, en el trigger de
        // Inicialización. Sin ella el `gclid` no queda en cookie de primera parte
        // y la conversión se pierde con los bloqueadores de cookies. Una sola
        // sirve para Ads y Floodlight.
        requirement: 'always',
        tagType: 'gclidw',
        kind: 'native',
        triggerType: 'INIT',
        idKind: null,
        nameHint: 'Vinculación de conversiones',
      },
    ],
    events: [
      { nameHint: 'Ads - Conversión', tagType: 'awct', trigger: 'CUSTOM_EVENT_PER_EVENT' },
      { nameHint: 'Ads - Remarketing', tagType: 'sp', trigger: 'CUSTOM_EVENT_PER_EVENT' },
    ],
    usesDataLayerVariables: true,
    sourceUrl: 'support.google.com/tagmanager/answer/6105160',
  },
  {
    id: 'floodlight',
    label: 'Floodlight (Campaign Manager 360)',
    base: {
      requirement: 'always',
      tagType: 'googtag',
      kind: 'native',
      triggerType: 'INIT',
      idKind: 'floodlight',
      nameHint: 'Floodlight - Base',
    },
    extraBases: [
      {
        // Misma Vinculación de conversiones que Ads: si ya existe en el
        // contenedor, se reutiliza (una sola etiqueta cubre las dos plataformas).
        requirement: 'always',
        tagType: 'gclidw',
        kind: 'native',
        triggerType: 'INIT',
        idKind: null,
        nameHint: 'Vinculación de conversiones',
      },
    ],
    events: [
      // Tipos verificados contra la API real (2026-09-17): `flc` (Counter) y
      // `fls` (Sales) existen; `flt` NO ("Unknown entity type"). El rechazo con
      // `advertiserId` vacío confirma que el tipo es válido y solo faltaba el
      // parámetro.
      { nameHint: 'Floodlight - Counter', tagType: 'flc', trigger: 'CUSTOM_EVENT_PER_EVENT' },
      { nameHint: 'Floodlight - Sales', tagType: 'fls', trigger: 'CUSTOM_EVENT_PER_EVENT' },
    ],
    usesDataLayerVariables: true,
    sourceUrl: 'developers.google.com/tag-platform/tag-manager/server-side/fl-setup',
  },
  {
    id: 'meta',
    label: 'Meta (Facebook) Pixel',
    // Coordenadas verificadas con la galería oficial (aportadas por el usuario,
    // 2026-09-17): tagmanager.google.com/gallery/#/owners/facebook/templates/GoogleTagManager-WebTemplate-For-FacebookPixel
    gallery: { owner: 'facebook', repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel' },
    base: {
      requirement: 'always',
      tagType: null,
      kind: 'gallery',
      triggerType: 'INIT',
      idKind: 'pixel',
      nameHint: 'Meta - Base',
    },
    events: [{ nameHint: 'Meta - Evento', tagType: 'gallery', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'searchengineland.com/meta-simplifies-pixel-setup-with-official-google-tag-manager-template-473882',
  },
  {
    id: 'tiktok',
    label: 'TikTok Pixel',
    // Coordenadas verificadas con fuente (2026-09-17): la galería comunitaria
    // referencia el repositorio de GitHub del vendor, y el README de TikTok
    // indica que su plantilla se instala desde la galería. Es la plantilla de
    // los EVENTOS: la base usa otra (ver `base.gallery`).
    gallery: { owner: 'tiktok', repository: 'gtm-template-pixel' },
    base: {
      requirement: 'always',
      tagType: null,
      kind: 'gallery',
      // La base NO la cubre la plantilla oficial: es un Custom HTML con el
      // "Base Code" del pixel. En vez de que un humano lo pegue a mano, se usa
      // la plantilla de galería `luratic/TikTok` (hallazgo del usuario,
      // 2026-09-18: https://tagmanager.google.com/gallery/#/owners/luratic/templates/TikTok).
      // Es de un tercero comunitario, así que: (1) es la ÚNICA excepción a
      // "solo plantillas oficiales" — documentada en SECURITY.md §24, (2) su
      // cuerpo es un único `injectScript` al CDN del propio TikTok
      // (`analytics.tiktok.com/i18n/pixel/sdk.js?sdkid=<id>`, verificado: ese
      // script define `window.ttq` y llama `ttq.load`/`ttq.page`, o sea es
      // compatible con la plantilla oficial de eventos), con el permiso
      // `inject_script` acotado a ese dominio, y (3) se fija la revisión `sha`
      // revisada para no tomar cambios en silencio.
      gallery: {
        owner: 'luratic',
        repository: 'TikTok',
        sha: TIKTOK_BASE_GALLERY_SHA,
      },
      triggerType: 'INIT',
      idKind: 'pixel',
      nameHint: 'TikTok - Base',
    },
    events: [{ nameHint: 'TikTok - Evento', tagType: 'gallery', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'github.com/tiktok/gtm-template-pixel (exige el Base Code primero) + tagmanager.google.com/gallery/#/owners/luratic/templates/TikTok',
  },
  {
    id: 'bing',
    label: 'Bing / Microsoft UET',
    // NATIVO, verificado contra la API (2026-09-17): `baut` es el tipo del tag
    // de UET (el create pide `uetqName`, o sea el nombre de la cola de UET);
    // `bzi` también existe como tipo nativo (se aceptó sin parámetros en el
    // create). No hace falta ninguna plantilla de la galería.
    base: {
      requirement: 'always',
      tagType: 'baut',
      kind: 'native',
      triggerType: 'INIT',
      idKind: 'uet',
      nameHint: 'Bing - Base',
    },
    events: [{ nameHint: 'Bing - Evento', tagType: 'baut', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'learn.microsoft.com/advertising/msa-help/hlp_ba_proc_uet_tms_gtm',
  },
  {
    id: 'clarity',
    label: 'Microsoft Clarity',
    // Coordenadas verificadas con fuente (2026-09-17): repositorio oficial de
    // Microsoft para su plantilla de GTM.
    gallery: { owner: 'microsoft', repository: 'clarity-gtm-template' },
    base: {
      requirement: 'always',
      tagType: null,
      kind: 'gallery',
      triggerType: 'INIT',
      idKind: 'project',
      nameHint: 'Clarity - Base',
    },
    // Clarity no tiene eventos: es sólo la base (el snippet de grabación).
    events: [],
    usesDataLayerVariables: false,
    sourceUrl: 'learn.microsoft.com/clarity/third-party-integrations/google-tag-manager',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    // LinkedIn Insight Tag: la base va en todas las páginas y se configura con
    // el **Partner ID**; las conversiones se identifican por su conversion id
    // (no por un nombre de evento), así que no hay mapeo de eventos estándar.
    // Coordenadas verificadas con la galería oficial (aportadas por el usuario,
    // 2026-09-17): tagmanager.google.com/gallery/#/owners/linkedin/templates/linkedin-gtm-community-template
    gallery: { owner: 'linkedin', repository: 'linkedin-gtm-community-template' },
    base: {
      requirement: 'always',
      tagType: null,
      kind: 'gallery',
      triggerType: 'INIT',
      idKind: 'partner',
      nameHint: 'LinkedIn - Base',
    },
    events: [{ nameHint: 'LinkedIn - Conversión', tagType: 'gallery', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'learn.microsoft.com/linkedin/marketing/conversions/conversions-api-gtm-guide',
  },
  {
    id: 'x_ads',
    label: 'X/Twitter Ads',
    // DOS plantillas OFICIALES del vendor — una para la base y otra para los
    // eventos — verificadas contra la galería el 2026-09-19 instalándolas y
    // leyendo su `templateData`:
    //   base   -> twitter/google-tag-manager-base-tag  ("Twitter Base Pixel",  galleryTemplateId PBZB3)
    //   evento -> twitter/google-tag-manager-event-tag ("Twitter Event Pixel", galleryTemplateId 5D4TS)
    // Lo leído: la base inyecta `static.ads-twitter.com/uwt.js` y se configura
    // con `pixel_id`; el tag de evento usa `event_id`/`conversion_id` + los datos
    // de la conversión y arma él mismo el `p_id` del hit.
    gallery: { owner: 'twitter', repository: 'google-tag-manager-event-tag' },
    base: {
      requirement: 'always',
      tagType: null,
      kind: 'gallery',
      gallery: { owner: 'twitter', repository: 'google-tag-manager-base-tag' },
      triggerType: 'INIT',
      idKind: 'pixel',
      nameHint: 'X - Base',
    },
    events: [{ nameHint: 'X - Evento', tagType: 'gallery', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'tagmanager.google.com/gallery/#/owners/twitter/templates/google-tag-manager-base-tag y .../google-tag-manager-event-tag',
  },
  {
    id: 'custom',
    label: 'Otra plataforma',
    // Sin plantilla ni base fija: el usuario elige esta opción y el agente le
    // pide por chat el NOMBRE de la plataforma y su SCRIPT oficial (nunca los
    // inventa). El tag es de Custom HTML y pasa por `validateCustomHTML`.
    base: {
      requirement: 'none',
      tagType: 'html',
      kind: 'custom-html',
      triggerType: 'INIT',
      idKind: null,
      nameHint: 'Custom - Base',
    },
    events: [{ nameHint: 'Custom - Evento', tagType: 'html', trigger: 'CUSTOM_EVENT_PER_EVENT' }],
    usesDataLayerVariables: true,
    sourceUrl: 'docs/ARCHITECTURE.md 12.8 (convención de nombres y flujo de destinos)',
  },
];

export const SUPPORTED_PLATFORMS: PlatformId[] = PLATFORM_CATALOG.map((platform) => platform.id);

/**
 * Spec de una plataforma por id. Lo usa `resolveGalleryTagType`
 * (`gtm/gallery-tag-type.ts`) para saber si el tag que se está creando va con
 * plantilla de galería o con un type nativo.
 */
export function getPlatformSpec(id: string): PlatformSpec | undefined {
  return PLATFORM_CATALOG.find((platform) => platform.id === id);
}

/** El tag de una plataforma de galería lleva el `type` de su plantilla instalada, no un type fijo. */
export function platformNeedsGalleryTemplate(spec: PlatformSpec): boolean {
  return spec.base?.kind === 'gallery' || spec.events.some((event) => event.tagType === 'gallery');
}

/**
 * Tipo del tag de una **plantilla de galería**: `cvt_<galleryTemplateId>`.
 *
 * Hallazgo real (export de un contenedor con las plantillas instaladas,
 * 2026-09-17): el tag de Meta Pixel es `cvt_5RM3Q` y el de LinkedIn
 * InsightTag 2.0 es `cvt_TB7ZX` — o sea, el `type` se deriva del
 * `galleryTemplateId` que viene en el `galleryReference` de la plantilla
 * instalada (`listTemplates`/`getTemplate`). Antes esto era el único dato que
 * no teníamos: sin él no se podía crear el tag de una plataforma de galería.
 */
export function galleryTemplateTagType(galleryTemplateId: string): string {
  return `cvt_${galleryTemplateId}`;
}

/** Plantilla de la galería que le corresponde a cada parte de una plataforma. */
export function galleryRefFor(spec: PlatformSpec, role: 'base' | 'event'): GalleryRef | undefined {
  return role === 'base' ? (spec.base?.gallery ?? spec.gallery) : spec.gallery;
}

/** ¿La base usa una plantilla DISTINTA a la de los eventos? (hoy sólo TikTok) */
export function baseHasOwnGalleryTemplate(spec: PlatformSpec): boolean {
  const base = spec.base?.gallery;
  if (!base || !spec.gallery) return false;
  return (
    base.owner.toLowerCase() !== spec.gallery.owner.toLowerCase() ||
    base.repository.toLowerCase() !== spec.gallery.repository.toLowerCase()
  );
}
