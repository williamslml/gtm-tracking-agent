/** Salud de un evento publicado: lo que dice su última prueba en el sitio y lo que llega a GA4. */
import type { CatalogCorrection, CatalogValidation } from '../../store/state.js';
import { dayIn } from '../../ga4/time.js';
import type { EventHealth } from '../states.js';

/** Una corrección sin publicar en 14 días deja de contar como abierta. */
export const CORRECTION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function isCorrectionOpen(input: {
  correction: CatalogCorrection | undefined;
  configFingerprint: string;
  validation: CatalogValidation | undefined;
  now?: Date;
}): boolean {
  const { correction, validation } = input;
  if (!correction || (input.now ?? new Date()).getTime() - Date.parse(correction.startedAt) >= CORRECTION_TTL_MS)
    return false;
  // Se cierra cuando ese evento cambió en lo publicado y la versión nueva pasó por el sitio.
  if (correction.configFingerprint === input.configFingerprint) return true;
  return (
    !validation || validation.configFingerprint !== input.configFingerprint || validation.outcome === 'unavailable'
  );
}

export function resolveEventHealth(input: {
  configFingerprint: string;
  validation?: CatalogValidation;
  /** `dataUntil` es un día en la zona horaria de la propiedad de GA4. */
  ga4?: { health: EventHealth; dataUntil: string; timezone: string } | null;
}): { health: EventHealth; possibleFalseAlarm: boolean } {
  // Una prueba de otra configuración no dice nada de la publicada.
  const current = input.validation?.configFingerprint === input.configFingerprint ? input.validation : undefined;
  if (current?.outcome === 'failed') return { health: 'failed', possibleFalseAlarm: false };
  const health = input.ga4?.health ?? 'no_data';
  if (health === 'degraded' || health === 'failed') {
    const { dataUntil, timezone } = input.ga4!;
    const passedLater = current?.outcome === 'passed' && dayIn(timezone, current.validatedAt) > dataUntil;
    return passedLater ? { health: 'ok', possibleFalseAlarm: true } : { health, possibleFalseAlarm: false };
  }
  return { health: current?.outcome === 'passed' ? 'ok' : health, possibleFalseAlarm: false };
}
