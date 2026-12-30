/** Días en la zona horaria de la propiedad de GA4. */
import { TZDate } from '@date-fns/tz';
import { format, subDays } from 'date-fns';

/** Semanas de historial con las que se decide qué es normal en cada evento. */
export const BASELINE_PERIODS = 3;

/**
 * Google puede tardar hasta 48 horas en terminar de procesar un día. Hoy y ayer no se
 * usan para decir que un evento cayó.
 */
export const PROCESSING_DAYS = 2;

const toDay = (date: Date) => format(date, 'yyyy-MM-dd');

export function lastCompleteDay(now: Date, timezone: string): string {
  return toDay(subDays(TZDate.tz(timezone, now.getTime()), PROCESSING_DAYS));
}

export function addDays(day: string, amount: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);
}

/** Los `count` días que terminan en `last`, del más antiguo al más reciente. */
export const daysEndingAt = (last: string, count: number) =>
  Array.from({ length: count }, (_, i) => addDays(last, i - count + 1));
