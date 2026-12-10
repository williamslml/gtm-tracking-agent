/**
 * Tipos compartidos referenciados en API.md (Tag, Trigger, Variable,
 * TagConfig, TriggerConfig, etc.) que el blueprint no detalla campo a
 * campo. Reflejan el shape real de la Tag Manager API v2 (objetos
 * `parameter: {type, key, value}[]`), simplificado a lo que Fase 1 usa.
 */
import type { Interaction } from '../browser/types.js';

export type EntityType = 'tag' | 'trigger' | 'variable';

export interface GtmParameter {
  type: string; // 'template' | 'boolean' | 'integer' | 'list' | 'map' | 'trigger_reference' | 'tag_reference'
  key: string;
  value?: string;
  /**
   * Parámetros anidados (solo para `type: 'list'`): las claves se ignoran
   * (así lo documenta la API — ver `Schema$Parameter.list`,
   * googleapis/.../tagmanager/v2.d.ts). Necesarios para `eventParameters` de
   * un tag de GA4 o los campos de una plantilla de terceros.
   */
  list?: GtmParameter[];
  /**
   * Parámetros anidados (solo para `type: 'map'`): cada uno DEBE tener
   * `key` y las claves no pueden repetirse dentro del mismo map.
   */
  map?: GtmParameter[];
}

export interface EntityRef {
  entityType: EntityType;
  entityId: string;
  entityName: string;
}

export interface Entity {
  entityType: EntityType;
  entityId: string;
  name: string;
  raw: unknown;
}

export type Tag = Entity & { entityType: 'tag' };
export type Trigger = Entity & { entityType: 'trigger' };
export type Variable = Entity & { entityType: 'variable' };

export interface TagConfig {
  name: string;
  type: string; // tipo de tag de GTM, ej. 'gaawe', 'html'
  /**
   * Plataforma de destino del catálogo (`meta`, `tiktok`, `clarity`,
   * `linkedin`… — ver `PLATFORM_CATALOG`). Es lo que permite resolver el
   * `type` real cuando la plataforma es de **galería**: su tag no usa un type
   * fijo como los nativos (`gaawe`, `awct`) sino `cvt_<galleryTemplateId>` de
   * la plantilla oficial instalada, que el modelo no puede conocer. Con esto
   * presente el backend resuelve el type solo (instalando la plantilla si
   * falta, con el consentimiento ya registrado al agregar la plataforma) y
   * **ignora lo que venga en `type`**. Para plataformas nativas se ignora.
   */
  platform?: string;
  /**
   * Si el tag que se está creando es la **base** de la plataforma o un
   * **evento** (`'base'` | `'event'`). Solo hace falta cuando la plataforma usa
   * plantillas de galería distintas para cada uno (hoy TikTok: la base es la
   * plantilla de `luratic`, los eventos la oficial de `tiktok`) — en ese caso,
   * sin esto el backend no resuelve el type y falla cerrado.
   */
  tagRole?: 'base' | 'event';
  parameter?: GtmParameter[];
  firingTriggerId?: string[];
  paused?: boolean;
}

export interface TriggerCondition {
  type: string;
  parameter: GtmParameter[];
}

/**
 * Config de un trigger (`gtm_create_trigger`/`gtm_update_trigger`). Los campos
 * a partir de `autoEventFilter` son los de los activadores NATIVOS de GTM (ver
 * gtm/native-triggers.ts, que los valida y los traduce al recurso de la API).
 */
export interface TriggerConfig {
  name: string;
  type: string; // tipo de trigger de GTM, ej. 'click', 'linkClick', 'CUSTOM_EVENT'
  customEventFilter?: Array<{ variable: string; equalsValue: string }>;
  filter?: TriggerCondition[];
  /** «Habilitar este activador cuando…» de Link Click, Form Submission y Timer. */
  autoEventFilter?: TriggerCondition[];
  /** Link Click y Form Submission: esperar a que disparen las etiquetas antes de seguir. */
  waitForTags?: boolean;
  /** Tiempo máximo de esa espera, en milisegundos (GTM usa 2000 por defecto). */
  waitForTagsTimeoutMs?: number;
  /** Link Click y Form Submission: solo si la acción no fue cancelada por otro código de la página. */
  checkValidation?: boolean;
  /** Timer: cada cuánto dispara y cuántas veces como máximo. */
  timer?: { intervalMs: number; limit: number; eventName?: string };
  /** Element Visibility: qué elemento observar y cuándo disparar. */
  elementVisibility?: {
    selectorType: 'css' | 'id';
    selector: string;
    firingFrequency?: 'once' | 'oncePerElement' | 'manyPerElement';
    minPercentVisible?: number;
    observeDomChanges?: boolean;
  };
  /** Scroll Depth: porcentajes verticales en los que dispara. */
  scrollDepth?: { verticalPercentages: number[] };
}

/**
 * Config de una variable de GTM (`gtm_create_variable`).
 *
 * El caso central del flujo de destinos es la **Data Layer Variable**
 * (`type: 'v'`), que es la que deja leer un campo del dataLayer desde un tag
 * de plataforma: `parameter: [{key: 'name', value: 'event_data.section'},
 * {key: 'dataLayerVersion', value: '2'}]` → en el tag se referencia como
 * `{{DataLayer - section}}` (ver docs/ARCHITECTURE.md, destinos).
 */
export interface VariableConfig {
  name: string;
  type: string; // tipo de variable de GTM, ej. 'v' (Data Layer Variable)
  parameter?: GtmParameter[];
}

/**
 * Especificación de QA de un pending_item (Fase 4) — lo que
 * browser_run_qa_suite necesita para probar ese item puntual una vez que
 * el workspace tiene una versión real y un environment de QA ligados.
 *
 * `eventConfig` (opcional, agregado junto con Preview 1 — ver
 * ARCHITECTURE.md 7.7/7.8): el mismo `EventConfig` que el chat le pasó a
 * `window.tracker.registerEvent` para este tag. Se guarda acá para que el
 * botón "Abrir QA manual" (Panel de Pendientes, item en `manual_required`)
 * arme el link real (`apps/frontend/lib/manual-qa-link.ts`) sin depender de
 * que el humano lo transcriba a mano — el SDK ya instalado en el sitio lee
 * ese mismo `eventConfig` del link y lo registra él mismo. Ausente en items
 * registrados antes de este cambio — el botón queda deshabilitado para esos.
 */
export interface QASpec {
  baseUrl: string;
  /**
   * Estilo del evento (ver gtm/tagging-style.ts). `native`: no hay push del SDK,
   * el QA se valida por el hit de red de la plataforma (`platformExpectations`
   * con `event`, o `networkMatchAll`) y nunca lleva `eventConfig`. Ausente en
   * items anteriores a este campo, que son todos del estilo `sdk`.
   */
  taggingStyle?: 'sdk' | 'native';
  interactions: Interaction[];
  expectedEvent: string;
  eventConfig?: Record<string, unknown>;
  /**
   * Modo smoke para etiquetas base (ver ARCHITECTURE.md 12.8): fragmentos de URL o
   * de cuerpo del request que tienen que verse en los requests de la página (ej.
   * `['clarity.ms']`). Se usa cuando el item es una base, que no emite evento al
   * dataLayer — en ese caso `expectedEvent` va vacío. Es un "alguno de estos".
   */
  networkMatch?: string[];
  /**
   * Como `networkMatch` pero **todos** los fragmentos tienen que aparecer (en la
   * URL o en el cuerpo del request, que es donde viajan los hits de plataforma:
   * GA4 manda `en=<evento>` y `ep.<param>=...` en el POST). Sirve para validar
   * que el tag de una plataforma disparó **con su evento y sus parámetros**, no
   * sólo que hubo un request al dominio (que lo satisfaría la base).
   */
  networkMatchAll?: string[];
  /** Cuántos hits/eventos se esperan (duplicados = bug). Ver browser/types.ts. */
  expectHits?: number;
  /**
   * Cuántas veces corre el item (default 1): con más de una, todas tienen que
   * dar el mismo resultado (intermitencia = no sirve como veredicto).
   */
  runs?: number;
  /** Valida la forma del evento (nombre snake_case + parámetros declarados con valor). */
  validatePayload?: boolean;
  /**
   * Contrato por plataforma (ver `tracking/types.ts`): "espero un hit de GA4 con
   * el evento X y estos parámetros". Reemplaza a los fragmentos escritos a mano
   * para lo común; `networkMatch`/`networkMatchAll` quedan para casos raros.
   */
  platformExpectations?: Array<{
    platform: string;
    event?: string;
    accountId?: string;
    params?: Record<string, string>;
  }>;
}

/**
 * Evidencia visual del elemento, tomada al DESCUBRIRLO (browser_find_element
 * o browser_request_manual_pick con purpose 'discover') — ver
 * gtm/discovery-screenshot.ts. `source` distingue si la tomó Playwright solo
 * o un humano vía el picker del SDK, para mostrarlo distinto en el detalle
 * de validación.
 */
export interface DiscoveryScreenshot {
  screenshot: string;
  capturedAt: string;
  source: 'automatic' | 'manual';
}

/**
 * Una entidad en conflicto entre el workspace y la versión base (Fase
 * concurrencia, ver ARCHITECTURE.md sección 9) — mismo shape que EntityRef,
 * con el nombre que usa API.md para el tipo de retorno de
 * gtm_get_workspace_status/gtm_sync_workspace.
 */
export type ConflictEntity = EntityRef;
