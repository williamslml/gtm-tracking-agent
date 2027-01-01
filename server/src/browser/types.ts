/** Tipos compartidos de las herramientas de navegador (docs/API.md). */
import type { PlatformExpectation, TrackingAnalysis } from '../tracking/types.js';
import type { ObservedEndpoint } from './endpoint-shape.js';
import type { SimulationRule } from './simulation-types.js';

export interface ContainerQaConfig {
  authorizationCode: string;
  environmentId: string;
}

/** Una interacción del usuario a reproducir en la página antes de esperar el evento. */
export type Interaction =
  | { type: 'goto'; url: string }
  | { type: 'click'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'wait'; ms: number }
  | { type: 'advance'; ms: number };

export interface DataLayerEvent {
  event?: string;
  [key: string]: unknown;
}

export interface NetworkCall {
  url: string;
  method: string;
  timestamp: number;
  /**
   * Cuerpo del request, si existe. Los tags que mandan su hit con `navigator.sendBeacon` (GA4) llevan ahí el
   * nombre del evento y los parámetros (`ep.*`), así que el `url` solo no alcanza para validar que el tag
   * disparó.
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
  /** Solo en la prueba previa: los pedidos al servidor, sin sus datos. */
  requests?: Array<ObservedEndpoint & { simulated?: SimulationRule['outcome'] }>;
  /** Decisiones del SDK cuando la prueba falla: por qué el evento no salió. */
  sdkTrace?: Array<{ id: string; reason: string; detail: unknown }>;
  /** La prueba dejó salir un envío, registro o compra real: repetirla lo haría otra vez. */
  sentToSite?: boolean;
  /** No se hicieron todas las corridas pedidas, para no repetir ese envío. */
  stoppedAfterSending?: boolean;
  /** Qué fragmentos de red se verificaron (evidencia de lo probado, no solo passed=true). */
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
  payloadWarnings?: string[];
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
   * `qaSpec.eventConfig` del pendiente. Falta cuando el evento ya existía en el sitio y no lo genera el SDK.
   * Identifica el evento correcto en el dataLayer (ver `buildDataLayerMatcher` en browser/datalayer.ts).
   */
  eventConfig?: Record<string, unknown>;
  /**
   * Modo smoke para **tags base**: dominios o fragmentos de URL que tienen que aparecer en los requests de
   * la página (por ejemplo `['clarity.ms']` o `['facebook.com/tr']`). Una base no emite evento al
   * dataLayer, así que se valida por red y `expectedEvent` queda vacío.
   */
  networkMatch?: string[];
  /**
   * Como `networkMatch`, pero **todos** los fragmentos tienen que aparecer (URL o cuerpo del request).
   * Permite exigir que un tag de plataforma disparó **con su evento y sus parámetros** (en GA4,
   * `en=<evento>` y `ep.section=home`) y no solo que hubo un request al dominio, que ya lo cumple el tag base.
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
  /** El tag es la base de una plataforma: su envío nace al cargar, no con la acción. Falta si no se sabe. */
  isBase?: boolean;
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
   * y con valor. Sin esto solo se compara el nombre del evento y un payload
   * incompleto pasa igual.
   */
  validatePayload?: boolean;
}

/** Ubicación aproximada de un elemento en la página, calculada por bounding box vs. viewport — ver element-finder.ts. */
export type ElementPosition = 'header' | 'footer' | 'left' | 'center' | 'right' | 'unknown';

/**
 * Candidato devuelto por `browser_find_element` — `selector` es un CSS
 * selector normal (id o path estructural), nunca un ref efímero de
 * Playwright: se guarda en el `qaSpec` del pendiente y se reusa mucho después,
 * en otra sesión de navegador.
 */
export interface ElementCandidate {
  selector: string;
  visibleText: string;
  tagName: string;
  position: ElementPosition;
  /**
   * Sección donde vive el elemento, o `null` si no hay ninguna. Permite razonar la sección ANTES de
   * construir el selector final.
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

/** Lo que se lee de cada elemento de la página en una sola pasada (ver element-collector.ts). */
export interface CollectedElement {
  /** Posición en la lista que queda en la página, para pedir después su selector. */
  index: number;
  kind: 'button' | 'link' | 'field' | 'select' | 'checkbox' | 'form';
  tagName: string;
  /** Texto que ve la persona: el propio, la etiqueta de un campo o el título de un formulario. */
  visibleText: string;
  /** Nombres técnicos (id, name, placeholder…): orientan, pero no son lo que la persona ve. */
  hints: string;
  boundingBox: { x: number; y: number; width: number; height: number };
  landmark: 'header' | 'footer' | null;
  /** Componentes repetidos que lo contienen, del más cercano al más lejano. */
  components: Array<{ name: string; selector: string; instances: number }>;
  /** Está dentro de un componente web que tiene más elementos: un selector solo puede tomar el componente entero. */
  isInsideSharedHost: boolean;
}

export interface ElementDescription {
  selector: string;
  section: { selector: string; description: string } | null;
}

export interface BrowserRunQaSuiteConfig {
  baseUrl: string;
  authorizationCode: string;
  environmentId: string;
  /**
   * Configuración por contenedor para el QA cruzado. Si falta, se usa authorizationCode/environmentId de arriba para cualquier gtm.js.
   */
  containerConfigs?: Record<string, ContainerQaConfig>;
  items: QaSuiteItem[];
}

/**
 * QA cruzado entre 2 contenedores. A diferencia de `BrowserRunQaSuiteConfig.items` (una sesión de
 * navegador POR item), aquí `emitter` y `receiver` comparten UNA sola página: en páginas separadas, el
 * receptor nunca vería el evento del emisor. `containerConfigs` es obligatorio y va por el `publicId` de
 * cada uno (`GTM-XXXXXXX`, el de la URL `gtm.js?id=...`), nunca por el `containerId` interno.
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
 * Valida un `EventConfig` contra la página real inyectando el SDK que trae el plugin
 * (`sdk/tracking-sdk.js`), SIN tocar GTM: sin versión, sin environment y sin `gtm_auth`/`gtm_preview`.
 * `eventConfig` se pasa tal cual a `window.tracker.registerEvent(eventConfig)`; su esquema completo vive
 * en `sdk/README.md`.
 */
export interface EventConfigPreviewConfig {
  baseUrl: string;
  eventConfig: Record<string, unknown>;
  interactions: Interaction[];
  expectedEvent: string;
  /** Respuestas inventadas para los pedidos del sitio. */
  simulate?: SimulationRule[];
}
