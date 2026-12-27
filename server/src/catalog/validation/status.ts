/** Estado de un evento publicado, con lo que dice su última prueba en el sitio y lo que llega a GA4. */
import type { EventHealthStatus } from '../../ga4/evaluator.js';
import type { CatalogCorrection, CatalogValidation } from '../../store/state.js';

export const EVENT_STATUSES = ['activo', 'degradado', 'fallido', 'pendiente', 'inactivo'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

/** Una corrección sin publicar en 14 días deja de contar como abierta. */
export const CORRECTION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function statusFromMonitoring(health: EventHealthStatus | null | undefined): EventStatus {
  if (health === 'normal') return 'activo';
  if (health === 'degradado') return 'degradado';
  if (health === 'caido') return 'fallido';
  return 'inactivo';
}

export function isCorrectionOpen(input: {
  correction: CatalogCorrection | undefined;
  configFingerprint: string;
  validation: CatalogValidation | undefined;
  now?: Date;
}): boolean {
  const { correction, validation } = input;
  if (!correction || (input.now ?? new Date()).getTime() - Date.parse(correction.startedAt) >= CORRECTION_TTL_MS) return false;
  // Se cierra cuando ese evento cambió en lo publicado y la versión nueva pasó por el sitio.
  if (correction.configFingerprint === input.configFingerprint) return true;
  return !validation || validation.configFingerprint !== input.configFingerprint || validation.outcome === 'unavailable';
}

export function resolveEventStatus(input: {
  configFingerprint: string;
  validation?: CatalogValidation;
  correction?: CatalogCorrection;
  ga4?: { health: EventHealthStatus; dataUntil: string } | null;
  now?: Date;
}): { status: EventStatus; possibleFalseAlarm: boolean } {
  if (isCorrectionOpen({ ...input, correction: input.correction, validation: input.validation })) {
    return { status: 'pendiente', possibleFalseAlarm: false };
  }
  // Una prueba de otra configuración no dice nada de la publicada.
  const current = input.validation?.configFingerprint === input.configFingerprint ? input.validation : undefined;
  if (current?.outcome === 'failed') return { status: 'fallido', possibleFalseAlarm: false };
  const health = input.ga4?.health;
  if (health === 'degradado' || health === 'caido') {
    const passedLater = current?.outcome === 'passed' && current.validatedAt.slice(0, 10) > input.ga4!.dataUntil;
    return passedLater ? { status: 'activo', possibleFalseAlarm: true } : { status: statusFromMonitoring(health), possibleFalseAlarm: false };
  }
  if (current?.outcome === 'passed') return { status: 'activo', possibleFalseAlarm: false };
  return { status: statusFromMonitoring(health), possibleFalseAlarm: false };
}
