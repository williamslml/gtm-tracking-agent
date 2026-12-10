/**
 * Cuándo toca validar cada evento publicado. Funciones puras.
 *
 * La validación automática solo corre mientras la app está abierta. Si estuvo
 * cerrada mucho tiempo (por ejemplo, 7 días), cada evento vencido se valida
 * UNA sola vez al volver: el vencimiento se calcula desde el último intento,
 * nunca contando cuántos períodos se perdieron.
 */
export const FREQUENCY_OPTIONS_HOURS = [1, 6, 12, 24] as const;
export type FrequencyHours = (typeof FREQUENCY_OPTIONS_HOURS)[number];
export const DEFAULT_FREQUENCY_HOURS: FrequencyHours = 24;

/**
 * Margen para que un evento de cada hora no se salte una vuelta del
 * programador: la vuelta que llega unos minutos antes de cumplirse la hora
 * igual lo cuenta como vencido.
 */
export const DUE_TOLERANCE_MS = 5 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

export function isFrequencyHours(value: unknown): value is FrequencyHours {
  return typeof value === 'number' && (FREQUENCY_OPTIONS_HOURS as readonly number[]).includes(value);
}

/** La del evento si tiene una propia; si no, la de la propiedad; si no, 24 h. */
export function effectiveFrequencyHours(eventOverride: number | null | undefined, propertyFrequency: number | null | undefined): FrequencyHours {
  if (isFrequencyHours(eventOverride)) return eventOverride;
  if (isFrequencyHours(propertyFrequency)) return propertyFrequency;
  return DEFAULT_FREQUENCY_HOURS;
}

export function isDue(lastAttemptAt: Date | null, frequencyHours: number, now: Date): boolean {
  if (!lastAttemptAt) return true;
  return now.getTime() - lastAttemptAt.getTime() >= frequencyHours * HOUR_MS - DUE_TOLERANCE_MS;
}

export interface SchedulableEvent {
  catalogEventId: string;
  lastAttemptAt: Date | null;
  frequencyHours: number;
}

/**
 * Los eventos vencidos, del más atrasado al menos atrasado (los que nunca se
 * validaron van primero). Cada evento aparece una sola vez, así que una app
 * cerrada varios días produce una sola validación por evento.
 */
export function selectDueEvents<T extends SchedulableEvent>(events: readonly T[], now: Date): T[] {
  const overdueBy = (event: T) =>
    event.lastAttemptAt ? now.getTime() - event.lastAttemptAt.getTime() - event.frequencyHours * HOUR_MS : Number.POSITIVE_INFINITY;
  return events
    .filter((event) => isDue(event.lastAttemptAt, event.frequencyHours, now))
    .sort((a, b) => {
      const difference = overdueBy(b) - overdueBy(a);
      return Number.isNaN(difference) ? 0 : difference;
    });
}
