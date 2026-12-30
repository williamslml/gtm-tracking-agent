/** Días en la zona horaria de la propiedad de GA4. */
import { TZDate } from '@date-fns/tz';
import { format, subDays } from 'date-fns';
import { AppError } from '../lib/errors.js';

/** Semanas de historial con las que se decide qué es normal en cada evento. */
export const BASELINE_PERIODS = 3;

/**
 * Google puede tardar hasta 48 horas en terminar de procesar un día. Hoy y ayer no se
 * usan para decir que un evento cayó.
 */
export const PROCESSING_DAYS = 2;

const toDay = (date: Date) => format(date, 'yyyy-MM-dd');

/** El día en que ocurrió algo, en la zona de la propiedad: así se compara con los días de GA4. */
export const dayIn = (timezone: string, instant: string): string => toDay(TZDate.tz(timezone, Date.parse(instant)));

export function lastCompleteDay(now: Date, timezone: string): string {
  const local = TZDate.tz(timezone, now.getTime());
  if (Number.isNaN(local.getTime()))
    throw new AppError(
      'VALIDATION_ERROR',
      `«${timezone}» no es una zona horaria. Corrígela en las notas del cliente (por ejemplo, America/Lima) o vuelve a vincular GA4.`
    );
  return toDay(subDays(local, PROCESSING_DAYS));
}

export function addDays(day: string, amount: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + amount * 86_400_000).toISOString().slice(0, 10);
}

/** Los `count` días que terminan en `last`, del más antiguo al más reciente. */
export const daysEndingAt = (last: string, count: number) =>
  Array.from({ length: count }, (_, i) => addDays(last, i - count + 1));
