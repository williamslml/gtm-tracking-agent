/**
 * Tipos compartidos referenciados en API.md (BrowserTools) que el blueprint
 * no detalla campo a campo — análogo a src/gtm/types.ts para GTMTools.
 */
import type { PlatformExpectation, TrackingAnalysis } from '../tracking/types.js';

export interface ContainerQaConfig {
  authorizationCode: string;
  environmentId: string;
}

/** Una interacción del usuario a reproducir en la página antes de esperar el evento. */
export type Interaction =
  | { type: 'goto'; url: string }
  | { type: 'click'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'wait'; ms: number };

export interface DataLayerEvent {
  event?: string;
  [key: string]: unknown;
}

export interface NetworkCall {
    url: string;
    method: string;
    timestamp: number;
    /**
     * Cuerpo del request cuando existe. Importante para las etiquetas de
     * plataforma que mandan su hit con `navigator.sendBeacon` (GA4): el POST
     * lleva los parámetros (el nombre del evento, `ep.*`) en el body, así que el
     * `url` solo no alcanza para validar que el tag disparó (hallazgo real
     * 2026-09-18).
     */
    body?: string;
    /**
     * Tipo de recurso de Playwright (`image`, `ping`, `fetch`, `xhr`…). Define el
     * **mecanismo** del hit en la capa de detección por red (`tracking/types.ts`)
     * y es lo que permite distinguir un pixel de imagen de un beacon o un fetch.
     */
    resourceType?: string;
  }

export interface QASuiteResult {
  itemId: string;
  /** Sesión de navegador de este item — se usa para llamar browser_get_datalayer/browser_get_network_calls/browser_screenshot después. */
  sessionId: string;
  passed: boolean;
  expectedEvent: string;
  observedDataLayer: DataLayerEvent[];
  error?: string;
  /** Qué fragmentos de red se verificaron (evidencia de lo probado, no sólo passed=true). */
  matchedNetworkFragments?: string[];
  /** Cuántos hits/eventos se contaron (con `expectHits` decide el pase). */
  hitCount?: number;
  /**
   * Detección por red del lote: hits por plataforma (con cuenta, evento,
   * parámetros, confianza y mecanismo), terceros reconocidos/no reconocidos y
   * cuántos cuerpos quedaron ilegibles por requests abortadas. Es la evidencia
   * que hace auditable el veredicto (ver `tracking/types.ts`).
   */
  tracking?: TrackingAnalysis;
  /** Errores de JS de la página (incluye `console.error`) — evidencia, no falla por sí solo. */
  pageErrors?: string[];
  /** Requests que fallaron (bloqueados, abortados, DNS) — evidencia para explicar un fallo. */
  failedRequests?: string[];
  /**
   * Solo en la validación en vivo (`runLiveCheck`): lo que la guarda de tráfico
   * capturó y abortó para que no llegara a las plataformas ni tuviera efectos
   * en el sitio (ver browser/live-traffic-guard.ts).
   */
  liveTraffic?: {
    blockedPlatformHits: Array<{ method: string; url: string }>;
    blockedSiteRequests: Array<{ method: string; url: string }>;
  };
  /** Claves de `event_data` que no están declaradas en el EventConfig (aviso, no falla). */
  payloadWarnings?
: string[];
}

export interface QaSuiteItem {
  itemId: string;
  /**
   * Estilo del evento (ver gtm/tagging-style.ts). `native`: no hay SDK en el
   * camino, así que nunca se espera su motor antes de interactuar y el veredicto
   * sale del hit de red de la plataforma. Ausente equivale a `sdk`.
   */
  taggingStyle?: 'sdk' | 'native';
  interactions: Interaction[];
  expectedEvent: string;
  /**
   * `qaSpec.eventConfig` del pending item (opcional: no está cuando el evento
   * ya existía en el contenedor del cliente y el chat no generó el push).
   * Necesario para identificar el evento correcto en el dataLayer — ver
   * `buildDataLayerMatcher` en browser/datalayer.ts.
   */
  eventConfig?: Record<string, unknown>;
  /**
   * Modo smoke para **etiquetas base** (ver ARCHITECTURE.md 12.8): dominios o
   * fragmentos de URL que tienen que aparecer en los requests de la página
   * (ej. `['clarity.ms']` para Clarity, `['facebook.com/tr']` para Meta). Una
   * base no emite evento al dataLayer, así que se valida por red — y por eso
   * `expectedEvent` queda vacío en esos items.
   */
  networkMatch?: string[];
  /**
   * Como `networkMatch` pero **todos** los fragmentos tienen que aparecer (URL o
   * cuerpo del request). Es lo que permite exigir que un tag de plataforma
   * disparó **con su evento y sus parámetros** (ej. GA4: `en=<evento>` +
   * `ep.section=home`), y no sólo que hubo un request al dominio — eso último lo
   * satisfaría la etiqueta base y daría un falso positivo (hallazgo real
   * 2026-09-18).
   */
  networkMatchAll?: string[];
  /**
   * Contrato por plataforma (ver `tracking/types.ts`): en vez de fragmentos
   * escritos a mano, se pide "un hit de GA4 con el evento X y estos parámetros" y
   * el runner lo compara contra los hits ya normalizados por la capa de detección
   * por red. Es la vía escalable; `networkMatch`/`networkMatchAll` siguen
   * disponibles para casos raros.
   */
  platformExpectations?: PlatformExpectation[];
  /**
   * Cuántos hits se esperan (URL/cuerpo del request, o entradas del dataLayer).
   * Sirve para detectar DUPLICADOS: un tag que dispara dos veces es un bug tan
   * real como uno que no dispara, y sin esto el QA pasaba igual. Si se omite,
   * alcanza con que llegue al menos uno.
   */
  expectHits?: number;
  /**
   * Cuántas veces corre el item (default 1). Con más de una, todas las corridas
   * tienen que dar el mismo resultado: un QA de navegador que pasa una vez y
   * falla la siguiente no sirve como veredicto (la intermitencia es el modo de
   * falla más común de estas pruebas).
   */
  runs?: number;
  /**
   * Valida la FORMA del evento en el dataLayer contra el `eventConfig` del item:
   * nombre en snake_case igual al del config, y cada parámetro declarado presente
   * y con valor. Sin esto sólo se compara el nombre del evento y un payload
   * incompleto pasa igual.
   */
  validatePayload?: boolean;

}

/** Ubicación aproximada de un elemento en la página, calculada por bounding box vs. viewport — ver element-finder.ts. */
export type ElementPosition = 'header' | 'footer' | 'left' | 'center' | 'right' | 'unknown';

/**
 * Candidato devuelto por `browser_find_element` — `selector` es un CSS
 * selector normal (id o path estructural), nunca un ref efímero de
 * Playwright: se guarda en `pending_items.qaSpec` y se reusa mucho después,
 * en otra sesión de navegador (ver ARCHITECTURE.md, sección de QA de
 * navegador).
 */
export interface ElementCandidate {
  selector: string;
  visibleText: string;
  tagName: string;
  position: ElementPosition;
  /**
   * Contexto de la sección/contenedor donde vive el elemento (mismo ancestro
   * clasificado que agrupa `PatternMatch`, ver `componentSignature` en
   * `RawElementInfo`) — `null` si no hay ninguno clasificado. Antes se
   * calculaba y se descartaba (ver `element-finder.ts`, `toElementCandidates`);
   * pedido explícito del usuario ("REGLAS PARA DESCUBRIMIENTO...") para que
   * el modelo pueda razonar la sección ANTES de construir el selector final,
   * mismo criterio que ya usa el flujo de selección manual.
   */
  section: { selector: string; description: string } | null;
}

/**
 * `mode: 'pattern'` de `browser_find_element` — un componente repetido
 * (Product Card, CTA de footer, etc.), no una instancia única. `selector` ya
 * viene generalizado (por la clase del contenedor compartido), pensado para
 * cubrir TODAS las instancias actuales y futuras del componente, nunca solo
 * la primera encontrada.
 */
export interface PatternMatch {
  selector: string;
  instanceCount: number;
  /** Hasta 3 textos de ejemplo de las instancias encontradas, para que el usuario confirme "esto es lo que veo". */
  sampleTexts: string[];
  position: ElementPosition;
}

/** Datos crudos de un elemento, extraídos en el navegador antes de armar el `ElementCandidate`/agrupar en `PatternMatch` (ver findElement en runner.ts). */
export interface RawElementInfo {
  selector: string;
  visibleText: string;
  tagName: string;
  boundingBox: { x: number; y: number; width: number; height: number } | null;
  /** Primera clase del ancestro clasificado más cercano (tope 6 niveles) — `null` si no hay ninguno. Agrupa instancias de un mismo componente repetido (ver findPatternMatches en element-finder.ts). */
  componentSignature: string | null;
  /** El elemento relativo a ese ancestro (misma jerarquía que `selector`: data-, aria-label, clase propia, tag solo) — junto con `componentSignature` arma el selector generalizado de un PatternMatch. */
  relativeSelector: string;
  /** Ver `ElementCandidate.section` — mismo ancestro que `componentSignature`, con su propio selector y una descripción acotada de sus hijos. */
  section: { selector: string; description: string } | null;
}

export interface BrowserRunQaSuiteConfig {
  baseUrl: string;
  authorizationCode: string;
  environmentId: string;
  /** Config por contenedor para QA cruzado multi-propiedad (ver ARCHITECTURE.md 12.3). Opcional: si no se pasa, se usa authorizationCode/environmentId de arriba para cualquier gtm.js. */
  containerConfigs?: Record<string, ContainerQaConfig>;
  items: QaSuiteItem[];
}

/**
 * QA cruzado real entre 2 contenedores (ARCHITECTURE.md 12.3/12.5) — a
 * diferencia de `BrowserRunQaSuiteConfig.items` (una sesión de navegador
 * POR item), acá `emitter`/`receiver` comparten UNA sola sesión/página: el
 * receptor nunca vería el evento que empujó el emisor si estuvieran en
 * páginas separadas. `containerConfigs` es obligatorio (siempre son 2
 * contenedores reales) y va keyeado por el `publicId` de cada uno
 * (`GTM-XXXXXXX`, el que usa la URL de `gtm.js?id=...`), nunca el
 * `containerId` interno.
 */
export interface PairedQaSuiteConfig {
  baseUrl: string;
  containerConfigs: Record<string, ContainerQaConfig>;
  /** El lado que dispara la interacción real (ej. click que hace el dataLayer.push). */
  emitter: QaSuiteItem;
  /** El lado que reacciona al push del emisor — normalmente sin interactions propias. */
  receiver: QaSuiteItem;
}

/**
 * Preview 1 (ARCHITECTURE.md 7.7) — valida un `EventConfig` contra la
 * página real inyectando el SDK que trae la app (`window.tracker`, `sdk/tracking-sdk.js`)
 * como contenido, por Playwright, SIN tocar GTM para nada (sin versión, sin
 * Environment, sin `gtm_auth`/`gtm_preview`). `eventConfig` es opaco acá —
 * se pasa tal cual a `window.tracker.registerEvent(eventConfig)` dentro de
 * la página; el schema completo vive en `sdk/README.md`, no se duplica acá.
 */
export interface EventConfigPreviewConfig {
  baseUrl: string;
  eventConfig: Record<string, unknown>;
  interactions: Interaction[];
  expectedEvent: string;
}
