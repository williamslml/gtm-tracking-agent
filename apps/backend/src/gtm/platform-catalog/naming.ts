/**
 * Nombres de eventos y de tags por plataforma: convención de cada una y cómo se pone el nombre del evento en el tag.
 */
import { type PlatformId } from './catalog.js';

/** Convención de nombres de cada plataforma (pedido explícito del usuario, 2026-09-17). */
export type EventNaming = 'snake_case' | 'PascalCase';

export interface PlatformNaming {
  /** Prefijo del nombre del tag en GTM, tal como se ve en el contenedor (ej. 'Google Ads', 'Meta', 'GA4'). */
  tagPrefix: string;
  /**
   * Sólo las plataformas de **analítica** usan `snake_case` y el formato
   * `[PLATAFORMA] - [CUSTOM/ECOMMERCE] - [evento]` en el nombre del tag. El
   * resto (Ads, píxeles, etc.) usa PascalCase para eventos custom y el formato
   * `[PLATAFORMA] - [Evento]`.
   */
  isAnalytics: boolean;
  eventNaming: EventNaming;
}

export const PLATFORM_NAMING: Record<PlatformId, PlatformNaming> = {
  ga4: { tagPrefix: 'GA4', isAnalytics: true, eventNaming: 'snake_case' },
  google_ads: { tagPrefix: 'Google Ads', isAnalytics: false, eventNaming: 'PascalCase' },
  floodlight: { tagPrefix: 'Floodlight', isAnalytics: false, eventNaming: 'PascalCase' },
  meta: { tagPrefix: 'Meta', isAnalytics: false, eventNaming: 'PascalCase' },
  tiktok: { tagPrefix: 'TikTok', isAnalytics: false, eventNaming: 'PascalCase' },
  bing: { tagPrefix: 'Microsoft', isAnalytics: false, eventNaming: 'PascalCase' },
  clarity: { tagPrefix: 'Clarity', isAnalytics: false, eventNaming: 'PascalCase' },
  linkedin: { tagPrefix: 'LinkedIn', isAnalytics: false, eventNaming: 'PascalCase' },
  // "Otra": el prefijo del tag sale del nombre que dé el usuario por chat.
  x_ads: { tagPrefix: 'X', isAnalytics: false, eventNaming: 'PascalCase' },
  custom: { tagPrefix: 'Custom', isAnalytics: false, eventNaming: 'PascalCase' },
};

/**
 * `registro_exitoso` / `registroExitoso` → `registro_exitoso`. Solo para nombres
 * de tags: el `event_name` del dataLayer lo define `toSnakeCase`
 * (browser/datalayer.ts), que replica al SDK y no separa camelCase.
 */
export function toSnakeCaseEventName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s\-.]+/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

/** `registro_exitoso` / `Registro exitoso` → `RegistroExitoso`. */
export function toPascalCaseEventName(value: string): string {
  const words = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s\-_.]+/)
    .filter((word) => word.length > 0);
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
    .replace(/[^A-Za-z0-9]/g, '');
}

/**
 * Nombre del evento **en la plataforma** (no el nombre crudo del dataLayer):
 * snake_case para analítica, PascalCase para el resto. Los eventos nativos ya
 * vienen con su nombre propio (ej. `Purchase` de Meta) y no se tocan.
 */
export function toPlatformEventName(platform: PlatformId, eventName: string): string {
  const naming = PLATFORM_NAMING[platform];
  return naming.eventNaming === 'snake_case'
    ? toSnakeCaseEventName(eventName)
    : toPascalCaseEventName(eventName);
}

/**
 * Cómo se pone el **nombre del evento** en el tag de cada plataforma —
 * hallazgo real del usuario (2026-09-18): no todas lo aceptan igual, y la
 * diferencia importa.
 *
 * - `literal-field`: el tag tiene un campo de texto donde va el nombre.
 * - `modes`: el tag expone un selector con modos (Meta): estándar (lista
 *   nativa), **custom (campo de texto libre)** y variable (macro). El sandbox
 *   decide `trackSingle` vs `trackSingleCustom` según si el nombre está en la
 *   lista nativa.
 * - `macro-only`: el único camino es el select de nativos o una **macro** — no
 *   hay campo de texto para custom, así que un evento custom exige crear una
 *   variable y referenciarla (TikTok). Ver `buildCustomEventVariableName`.
 * - `none`: el tag no lleva nombre de evento (la conversión se identifica por
 *   su ID) o el evento no existe (Clarity).
 */
export type EventNameMode =
  | { kind: 'literal-field'; field: string }
  | { kind: 'modes'; field: string; standardField: string; customField: string; variableField: string }
  | { kind: 'macro-only'; field: string }
  | { kind: 'none'; reason: string };

export const PLATFORM_EVENT_NAME_MODE: Record<PlatformId, EventNameMode> = {
  ga4: { kind: 'literal-field', field: 'eventName' },
  google_ads: { kind: 'none', reason: 'La conversión se identifica por su ID y conversion label, no por un nombre.' },
  floodlight: { kind: 'none', reason: 'La conversión se identifica por group tag + activity tag, no por un nombre.' },
  meta: {
    kind: 'modes',
    field: 'eventName',
    standardField: 'standardEventName',
    customField: 'customEventName',
    variableField: 'variableEventName',
  },
  tiktok: { kind: 'macro-only', field: 'event' },
  bing: { kind: 'literal-field', field: 'customEventAction' },
  clarity: { kind: 'none', reason: 'Clarity no tiene tags de evento: solo la base.' },
  linkedin: { kind: 'none', reason: 'La conversión se identifica por su ID, no por un nombre.' },
  x_ads: {
    kind: 'none',
    reason: 'El evento se identifica por su ID de conversión de Ads Manager (`event_id`/`conversion_id`), no por un nombre libre.',
  },
  custom: { kind: 'literal-field', field: 'eventName' },
};

/**
 * Nombre de la **constante** que guarda el nombre de un evento custom cuando la
 * plataforma no tiene campo de texto libre (TikTok).
 *
 * Convención pedida explícitamente por el usuario (2026-09-18):
 * `[Nombre de plataforma] - [Nombre de evento]`, sin corchetes —
 * ej. `TikTok - RegistroExitoso`. Se usa el mismo prefijo de plataforma que los
 * nombres de tag (`PLATFORM_NAMING.tagPrefix`), así que la constante y el tag
 * de ese evento se leen igual.
 */
export function buildCustomEventVariableName(platform: PlatformId, eventName: string): string {
  return `${PLATFORM_NAMING[platform].tagPrefix} - ${toPlatformEventName(platform, eventName)}`;
}

/** Cómo se pone el nombre del evento, en una línea, para el checklist del prompt. */
export function describeEventNameMode(platform: PlatformId): string {
  const mode = PLATFORM_EVENT_NAME_MODE[platform];
  switch (mode.kind) {
    case 'literal-field':
      return `campo de texto "${mode.field}"`;
    case 'modes':
      return `campo "${mode.field}": nativo en "${mode.standardField}", evento custom en "${mode.customField}" (texto libre) o en "${mode.variableField}" (variable)`;
    case 'macro-only':
      return `campo "${mode.field}": los nativos son valores del select; un evento custom NO tiene campo de texto, así que primero crea la constante "${buildCustomEventVariableName(platform, '<Evento>')}" (gtm_create_variable, type 'c') y referénciala como {{...}}`;
    case 'none':
      return `no lleva (${mode.reason})`;
  }
}
