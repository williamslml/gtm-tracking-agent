/**
 * Estado de una palabra de cada evento publicado, el mismo en Catálogo y en
 * Monitoreo (decisión del usuario, 2026-12-06):
 *
 * - `activo`: llega con normalidad.
 * - `degradado`: llega mucho menos de lo esperado.
 * - `fallido`: dejó de llegar.
 * - `pendiente`: se está corrigiendo y espera validación o aprobación.
 * - `inactivo`: todavía no hay datos para evaluarlo.
 *
 * Se alinea con los estados internos del Monitoreo de GA4
 * (`normal`/`degradado`/`caido`/`sin_datos`, `ga4/evaluator.ts`) y con el
 * resultado de la validación en vivo. Funciones puras: sin base de datos.
 */
import type { EventHealthStatus as Ga4HealthStatus } from '../../ga4/evaluator.js';

export const EVENT_STATUSES = ['activo', 'degradado', 'fallido', 'pendiente', 'inactivo'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Una corrección que nadie terminó deja de mostrarse como «Pendiente» pasado este plazo. */
export const CORRECTION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Estado interno del Monitoreo de GA4 → estado de una palabra. */
export function statusFromMonitoring(status: Ga4HealthStatus | null | undefined): EventStatus {
  switch (status) {
    case 'normal':
      return 'activo';
    case 'degradado':
      return 'degradado';
    case 'caido':
      return 'fallido';
    default:
      return 'inactivo';
  }
}

export interface EventStatusInput {
  /** Fecha de la publicación vigente del evento. */
  publishedAt: Date;
  correctionStartedAt: Date | null;
  /**
   * La publicación vigente cambió la etiqueta o el activador del evento desde
   * que se abrió la corrección (`catalog/config-fingerprint.ts`). Otra
   * publicación de la misma propiedad no cuenta.
   */
  correctionPublished: boolean;
  lastOutcome: 'passed' | 'failed' | null;
  lastValidatedAt: Date | null;
  ga4Status: Ga4HealthStatus | null;
  ga4DropDetectedAt: Date | null;
  now?: Date;
}

export interface ResolvedEventStatus {
  status: EventStatus;
  /** La última validación pasó después de que GA4 mostrara la caída: puede ser una falsa alarma. */
  possibleFalseAlarm: boolean;
}

/**
 * Hay una corrección abierta mientras no venza y falte alguno de sus pasos:
 * publicar un cambio en la etiqueta o el activador del evento, o validarlo en
 * vivo después de publicarlo.
 */
export function isCorrectionOpen(
  input: Pick<EventStatusInput, 'publishedAt' | 'correctionStartedAt' | 'correctionPublished' | 'lastValidatedAt' | 'now'>
): boolean {
  if (!input.correctionStartedAt) return false;
  const now = (input.now ?? new Date()).getTime();
  if (now - input.correctionStartedAt.getTime() >= CORRECTION_TTL_MS) return false;
  if (!input.correctionPublished) return true;
  return !input.lastValidatedAt || input.lastValidatedAt.getTime() < input.publishedAt.getTime();
}

/** La corrección ya se publicó y falta validarla en vivo: la validación programada la toma primero. */
export function needsPostCorrectionValidation(
  input: Pick<EventStatusInput, 'publishedAt' | 'correctionStartedAt' | 'correctionPublished' | 'now'> & { lastAttemptAt: Date | null }
): boolean {
  if (!input.correctionStartedAt || !input.correctionPublished) return false;
  const now = (input.now ?? new Date()).getTime();
  if (now - input.correctionStartedAt.getTime() >= CORRECTION_TTL_MS) return false;
  return !input.lastAttemptAt || input.lastAttemptAt.getTime() < input.publishedAt.getTime();
}

/**
 * Prioridad, de mayor a menor:
 * 1. Corrección abierta → `pendiente`.
 * 2. La última validación falló → `fallido` (es evidencia directa del sitio).
 * 3. GA4 muestra una caída vigente: si una validación posterior pasó, el evento
 *    funciona y la caída puede ser una falsa alarma → `activo`; si no,
 *    manda el Monitoreo (`degradado` o `fallido`).
 * 4. La última validación pasó → `activo`.
 * 5. Sin validación: lo que diga el Monitoreo, o `inactivo`.
 */
export function resolveEventStatus(input: EventStatusInput): ResolvedEventStatus {
  if (isCorrectionOpen(input)) return { status: 'pendiente', possibleFalseAlarm: false };
  if (input.lastOutcome === 'failed') return { status: 'fallido', possibleFalseAlarm: false };

  const dropInGa4 = input.ga4Status === 'degradado' || input.ga4Status === 'caido';
  if (dropInGa4) {
    const passedAfterDrop =
      input.lastOutcome === 'passed' &&
      input.lastValidatedAt !== null &&
      input.ga4DropDetectedAt !== null &&
      input.lastValidatedAt.getTime() >= input.ga4DropDetectedAt.getTime();
    if (passedAfterDrop) return { status: 'activo', possibleFalseAlarm: true };
    return { status: statusFromMonitoring(input.ga4Status), possibleFalseAlarm: false };
  }

  if (input.lastOutcome === 'passed') return { status: 'activo', possibleFalseAlarm: false };
  return { status: statusFromMonitoring(input.ga4Status), possibleFalseAlarm: false };
}
