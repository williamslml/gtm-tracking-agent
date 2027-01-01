/**
 * Capa de **detección de tracking por red**.
 *
 * Vive encima de lo que ya captura el runner de Playwright (URL, método, `resourceType`, cuerpo del
 * request) y responde: *¿qué hit real mandó el navegador, a qué plataforma, con qué evento y qué
 * parámetros?* El QA compara después eso contra lo esperado del item
 * (`expectedEvent`/`platformExpectations`).
 *
 * Ideas tomadas de Omnibug (MIT: diccionarios de parámetros por plataforma y patrones de URL), PixelTracer
 * (MIT: configuración declarativa con `queryPatterns`, `confidence` 0..1, filtros y prioridades) y
 * OpenTechAnalyzer (MIT: forma de fingerprint `requestHost` y relación `implies`).
 */

/** Plataformas con detección de red implementada. */
export const TRACKING_PLATFORMS = [
  'ga4',
  'google_ads',
  'floodlight',
  'meta',
  'tiktok',
  'bing_uet',
  'clarity',
  'linkedin',
  'x_ads',
] as const;
export type TrackingPlatform = (typeof TRACKING_PLATFORMS)[number];

/** La detección por red usa `bing_uet`; el catálogo de destinos, `bing`. Lo demás se llama igual en los dos. */
export const toTrackingPlatform = <T extends string>(platform: T) => (platform === 'bing' ? 'bing_uet' : platform);
export const toCatalogPlatform = (platform: string) => (platform === 'bing_uet' ? 'bing' : platform);

export type TrackingCategory = 'analytics' | 'advertising' | 'replay' | 'tag-manager';

/** Mecanismo de transporte del hit, inferido del método y del `resourceType`. */
export type HitMechanism = 'beacon' | 'fetch' | 'xhr' | 'img' | 'unknown' | 'js';

/**
 * Request tal como la consume el detector. Es un subconjunto de lo que ya
 * captura el runner (browser/types.ts `NetworkCall`) más dos datos que el runner
 * conoce y el detector no puede deducir: `resourceType` (para el mecanismo) y
 * `aborted` (un POST abortado por la navegación deja el cuerpo ilegible — pasa
 * con GA4 en un click que navega).
 */
export interface TrackingRequest {
  url: string;
  method: string;
  body?: string;
  resourceType?: string;
  aborted?: boolean;
}

/** Payload normalizado: query + cuerpo, aplanado, con un segmento por hit. */
export interface ParsedPayload {
  /**
   * Parámetros del request aplanados con paths (`ep.section`, `context.pixel.code`,
   * `cd[value]`). Query y cuerpo se fusionan: el cuerpo pisa la query si repite
   * clave (es el más específico del hit).
   */
  params: Record<string, string>;
  /**
   * Un elemento por HIT. Casi siempre uno solo; GA4 agrupa varios hits en un
   * mismo POST separados por `\r\n` (cada línea es un hit con sus propios
   * parámetros), y contarlos/leerlos bien es lo que evita confundir "un request"
   * con "un evento".
   */
  batches: Array<Record<string, string>>;
  /** `false` cuando el cuerpo existe pero no se pudo leer (request abortada). */
  bodyReadable: boolean;
  mechanism: HitMechanism;
}

/** Señales que matchearon y con qué fuerza — es la evidencia del veredicto. */
export interface ProviderMatch {
  /** 0..1. Por debajo del umbral del provider no se reporta como detección. */
  confidence: number;
  /** Qué reglas matchearon, en criollo (`host:google-analytics.com`, `param:tid`). */
  matched: string[];
}

export interface TrackingHit {
  platform: TrackingPlatform;
  label: string;
  category: TrackingCategory;
  /** ID de cuenta/pixel del hit (`tid`, `id`, `pid`, `ti`, `sdkid`, `txn_id`…). */
  accountId: string | null;
  /** Nombre del evento tal como lo manda la plataforma (no normalizado). */
  event: string | null;
  /** Parámetros del hit, aplanados. */
  params: Record<string, string>;
  confidence: number;
  matched: string[];
  mechanism: HitMechanism;
  bodyReadable: boolean;
  request: { url: string; method: string };
  /** Problemas detectados por el provider (evento fuera del enum, cuenta vacía…). */
  problems: string[];
}

/**
 * Un detector por plataforma. Deliberadamente chico y sincrónico: el payload se
 * parsea UNA vez en `payload.ts` y cada provider lo consume. No hay
 * `extractEvent`/`extractParameters` separados porque los dos leen lo mismo (la
 * separación que proponía PixelTracer se pisa con `parse`).
 */
export interface TrackingProvider {
  platform: TrackingPlatform;
  label: string;
  category: TrackingCategory;
  /** Hosts (sufijo o igualdad) para el pre-filtro barato del registry. */
  hosts: string[];
  /** Tipo de evento nativo, si el vendor publica una lista cerrada. */
  knownEvents?: readonly string[];
  /** Umbral propio de confianza (default: `DEFAULT_CONFIDENCE_FLOOR`). */
  confidenceFloor?: number;
  /** ¿El hit tiene que traer cuerpo para considerarse completo? (POST JSON, ej. TikTok) */
  requiresBody?: boolean;
  match(request: TrackingRequest, payload: ParsedPayload): ProviderMatch | null;
  parse(
    request: TrackingRequest,
    payload: ParsedPayload
  ): { accountId: string | null; event: string | null; params: Record<string, string> };
  /** Problemas del hit ya parseado (no falla el match: se reportan). */
  validate(hit: TrackingHit): string[];
}

/** Resultado del análisis de un lote de requests. */
export interface TrackingAnalysis {
  hits: TrackingHit[];
  /** Hosts de terceros que no reconoce ningún provider ni el catálogo de vendors. */
  unknownRequests: Array<{ host: string; count: number; sampleUrl: string }>;
  /** Hosts reconocidos como vendor conocido pero sin provider propio (ej. Hotjar). */
  knownVendors: Array<{ host: string; label: string; count: number }>;
  /** Cuántos requests quedaron con el cuerpo ilegible (abortados). */
  abortedBodies: number;
}

/**
 * Qué hit espera el contrato del item. Reemplaza a los fragmentos escritos a
 * mano (`networkMatchAll`) para lo común: el runner compara estas expectativas
 * contra los hits normalizados en vez de contra strings sueltos.
 */
export interface PlatformExpectation {
  /** Id de plataforma del catálogo de detección (ej. `ga4`, `meta`). Se compara por igualdad con el hit. */
  platform: string;
  /** Nombre del evento tal como lo manda la plataforma (ej. `button_click_...`, `Purchase`). */
  event?: string;
  /** ID de cuenta/pixel que tiene que traer el hit. */
  accountId?: string;
  /** Parámetros que tienen que estar con ese valor (subconjunto). */
  params?: Record<string, string>;
}

export const DEFAULT_CONFIDENCE_FLOOR = 0.6;
