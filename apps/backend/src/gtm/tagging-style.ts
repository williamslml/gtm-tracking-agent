/**
 * Estilos de etiquetado de una propiedad (ver ARCHITECTURE.md 7.13).
 *
 * - `sdk`: el estilo propio de GTM Tracking Agent. El SDK de tracking registra el evento
 *   (Custom HTML con `window.tracker.registerEvent`) y lo empuja al dataLayer
 *   como `custom.track`/`ecommerce.track`; las etiquetas de plataforma se
 *   disparan con un Custom Event sobre ese push.
 * - `native`: el estilo de GTM de toda la vida. La etiqueta de la plataforma
 *   (evento de GA4, Meta, Google Ads, TikTok, LinkedIn…) se dispara con los
 *   activadores propios de GTM: clic, envío de formulario, visibilidad de un
 *   elemento, scroll, cambio de historial, temporizador, vistas de página con
 *   condiciones de URL o un evento del dataLayer que el sitio ya emite.
 *
 * Una propiedad declara qué estilos admite (uno o los dos) y el estilo se
 * decide POR EVENTO: un mismo contenedor puede tener eventos de los dos tipos.
 * Este módulo es puro (sin base ni GTM) para poder probar cada regla aislada.
 */
import type { tagmanager_v2 } from 'googleapis';

export const TAGGING_STYLES = ['sdk', 'native'] as const;
export type TaggingStyle = (typeof TAGGING_STYLES)[number];

/** Valor de las filas anteriores a este campo: el único estilo que existía. */
export const DEFAULT_TAGGING_STYLES: readonly TaggingStyle[] = ['sdk'];

/**
 * Deja la lista en forma canónica (sin repetidos y en el orden de
 * `TAGGING_STYLES`). Lanza si queda vacía o trae un valor desconocido: una
 * propiedad sin ningún estilo no podría etiquetar nada.
 */
export function normalizeTaggingStyles(input: readonly string[]): TaggingStyle[] {
  const unknown = input.filter((style) => !(TAGGING_STYLES as readonly string[]).includes(style));
  if (unknown.length > 0) {
    throw new Error(`Estilo de etiquetado desconocido: ${unknown.join(', ')}`);
  }
  const normalized = TAGGING_STYLES.filter((style) => input.includes(style));
  if (normalized.length === 0) {
    throw new Error('La propiedad tiene que admitir al menos un estilo de etiquetado');
  }
  return normalized;
}

/** Estilos de la propiedad, tolerando una fila sin el campo (equivale a `["sdk"]`). */
export function taggingStylesOf(property: { taggingStyles?: readonly TaggingStyle[] | null }): TaggingStyle[] {
  const styles = property.taggingStyles ?? [];
  return styles.length > 0 ? normalizeTaggingStyles(styles) : [...DEFAULT_TAGGING_STYLES];
}

export function allowsTaggingStyle(
  property: { taggingStyles?: readonly TaggingStyle[] | null },
  style: TaggingStyle
): boolean {
  return taggingStylesOf(property).includes(style);
}

/**
 * Estilo de un evento cuando el pedido no lo fija: si la propiedad admite uno
 * solo, ese. Con los dos, `null`: lo decide el chat (siguiendo cómo están
 * hechos los eventos parecidos del contenedor o preguntando una vez).
 */
export function implicitTaggingStyle(property: { taggingStyles?: readonly TaggingStyle[] | null }): TaggingStyle | null {
  const styles = taggingStylesOf(property);
  return styles.length === 1 ? styles[0] : null;
}

// ---------------------------------------------------------------------------
// Detección sobre la versión publicada
// ---------------------------------------------------------------------------

/** Eventos del dataLayer que empuja el SDK de GTM Tracking Agent. */
const SDK_DATALAYER_EVENTS = new Set(['custom.track', 'ecommerce.track']);

/**
 * Activadores de interacción o de página propios de GTM. Se comparan sin
 * mayúsculas ni guiones bajos porque la API los devuelve en lowerCamel
 * (`linkClick`) y las exportaciones del contenedor en mayúsculas (`LINK_CLICK`).
 */
const NATIVE_INTERACTION_TRIGGERS = new Set([
  'click',
  'linkclick',
  'formsubmission',
  'elementvisibility',
  'scrolldepth',
  'historychange',
  'timer',
  'youtubevideo',
  'jserror',
]);
const PAGE_TRIGGERS = new Set(['pageview', 'domready', 'windowloaded']);

export function canonicalTriggerType(type: string | null | undefined): string {
  return (type ?? '').replace(/_/g, '').toLowerCase();
}

/** Tipos de etiqueta que no son un evento: Custom HTML, la base de Google y bases de terceros. */
const NON_EVENT_TAG_TYPES = new Set(['html', 'img', 'googtag', 'gaawc', 'ua']);

function isSdkInstallTag(tag: tagmanager_v2.Schema$Tag): boolean {
  if (tag.type !== 'html') return false;
  const html = tag.parameter?.find((parameter) => parameter.key === 'html')?.value ?? '';
  return (tag.name ?? '').includes('SDK de Tracking') || html.includes('__trackingSdkDispatcher') || html.includes('trackerQueue');
}

/** Valor literal del primer filtro `_event` de un Custom Event, si lo tiene. */
function customEventName(trigger: tagmanager_v2.Schema$Trigger): string | null {
  for (const condition of trigger.customEventFilter ?? []) {
    const arg0 = condition.parameter?.find((parameter) => parameter.key === 'arg0')?.value;
    const arg1 = condition.parameter?.find((parameter) => parameter.key === 'arg1')?.value;
    if (arg0 === '{{_event}}' && arg1) return arg1;
  }
  return null;
}

/**
 * Estilo con el que está hecho un activador. `null` cuando no dice nada (una
 * vista de página sin condiciones es la base de cualquier contenedor).
 */
export function triggerTaggingStyle(trigger: tagmanager_v2.Schema$Trigger): TaggingStyle | null {
  const type = canonicalTriggerType(trigger.type);
  if (type === 'customevent') {
    const event = customEventName(trigger);
    if (!event) return null;
    return SDK_DATALAYER_EVENTS.has(event) ? 'sdk' : 'native';
  }
  if (NATIVE_INTERACTION_TRIGGERS.has(type)) return 'native';
  if (PAGE_TRIGGERS.has(type) && (trigger.filter?.length ?? 0) > 0) return 'native';
  return null;
}

/**
 * Nombre del evento que manda una etiqueta de plataforma, leído de sus
 * parámetros (GA4 `eventName`; las plantillas de terceros usan `eventName`,
 * `event` o `eventType`). Solo valores literales: una referencia `{{...}}` no
 * dice el nombre real. `null` si la etiqueta no lo declara.
 */
const EVENT_NAME_KEYS = ['eventName', 'event', 'eventType', 'standardEventName', 'customEventName'];

export function extractTagEventName(tag: tagmanager_v2.Schema$Tag): string | null {
  if (!tag.type || NON_EVENT_TAG_TYPES.has(tag.type)) return null;
  for (const key of EVENT_NAME_KEYS) {
    const value = tag.parameter?.find((parameter) => parameter.key === key)?.value?.trim();
    if (value && !value.includes('{{')) return value;
  }
  return null;
}

export interface TaggingStyleExample {
  tagName: string;
  eventName: string | null;
  triggerType: string;
}

export interface TaggingStyleAnalysis {
  /** El tag del SDK de tracking está en la versión. */
  sdkInstalled: boolean;
  /** Etiquetas de evento disparadas por el push del SDK. */
  sdkEventCount: number;
  /** Etiquetas de plataforma disparadas por activadores propios de GTM. */
  nativeEventCount: number;
  /** Hasta 10 ejemplos de eventos nativos, para que el chat imite cómo están hechos. */
  nativeExamples: TaggingStyleExample[];
  /** Estilos sugeridos para la propiedad según lo que ya hay publicado. */
  suggestedStyles: TaggingStyle[];
}

/**
 * Cómo está etiquetado el contenedor, a partir de una versión (la publicada).
 * Sugiere `native` solo si hay etiquetas de plataforma disparadas por
 * activadores nativos y nada del SDK; los dos estilos si conviven; y `sdk`
 * en cualquier otro caso (contenedor vacío o solo SDK), que es el valor por
 * defecto. Es una sugerencia: nunca cambia la propiedad por sí sola.
 */
export function analyzeTaggingStyle(version: tagmanager_v2.Schema$ContainerVersion): TaggingStyleAnalysis {
  const triggersById = new Map((version.trigger ?? []).map((trigger) => [trigger.triggerId ?? '', trigger]));
  const sdkInstalled = (version.tag ?? []).some((tag) => tag.paused !== true && isSdkInstallTag(tag));
  let sdkEventCount = 0;
  let nativeEventCount = 0;
  const nativeExamples: TaggingStyleExample[] = [];

  for (const tag of version.tag ?? []) {
    if (tag.paused === true || isSdkInstallTag(tag)) continue;
    const styles = (tag.firingTriggerId ?? [])
      .map((id) => triggersById.get(id))
      .filter((trigger): trigger is tagmanager_v2.Schema$Trigger => Boolean(trigger))
      .map((trigger) => ({ trigger, style: triggerTaggingStyle(trigger) }));
    if (styles.some((entry) => entry.style === 'sdk')) {
      sdkEventCount += 1;
      continue;
    }
    const native = styles.find((entry) => entry.style === 'native');
    // Un Custom HTML con activador nativo no es el estilo nativo de una
    // plataforma: el estilo nativo es la etiqueta de la plataforma misma.
    if (!native || tag.type === 'html' || NON_EVENT_TAG_TYPES.has(tag.type ?? '')) continue;
    nativeEventCount += 1;
    if (nativeExamples.length < 10) {
      nativeExamples.push({
        tagName: tag.name ?? tag.tagId ?? '',
        eventName: extractTagEventName(tag),
        triggerType: native.trigger.type ?? '',
      });
    }
  }

  const usesSdk = sdkInstalled || sdkEventCount > 0;
  const suggestedStyles: TaggingStyle[] =
    nativeEventCount > 0 ? (usesSdk ? ['sdk', 'native'] : ['native']) : [...DEFAULT_TAGGING_STYLES];
  return { sdkInstalled, sdkEventCount, nativeEventCount, nativeExamples, suggestedStyles };
}
