/**
 * Utilidades de tiempo del Monitoreo GA4, Fase 2 (D1/D7/G2/G3) — todo lo que
 * necesita saber en qué "hora local de la
 * propiedad" cae un dato de GA4, sin duplicar la conversión de tz en cada
 * módulo. `@date-fns/tz` (`TZDate`) es la vía oficial de `date-fns` v4 para
 * timezone real con reglas de DST (ver 10.1/10.2 del plan) — nunca offsets
 * fijos calculados a mano.
 *
 * GA4 `dateHour` = `YYYYMMDDHH` interpretado en el reporting time zone de la
 * propiedad (`response.metadata.timeZone`, que a su vez coincide con
 * `ga4_property_mappings.timezone` guardado en Fase 1). `dateRanges` de
 * `runReport` solo tiene granularidad de DÍA (no de hora) — por eso el
 * collector siempre pide un rango de días completo y filtra a horas maduras
 * client-side, nunca un rango de horas server-side (no existe).
 */
import { TZDate } from '@date-fns/tz';
import { subDays, subHours, startOfHour, format } from 'date-fns';

/** Horas hacia atrás que GA4 tarda en madurar un dato no-intraday (D2/G2 del plan — no hay cifra oficial fija, este es el margen que adopta el proyecto). */
export const MATURE_HOURS = 4;

/** Sin una fila nueva en más de esto, los datos se muestran desactualizados (D5). Con la recolección fallando además `STALE_FAILED_RUNS` veces seguidas, se marca `disconnected`. */
export const STALE_HOURS = 24;

/** Corridas fallidas seguidas que hacen falta para desconectar: con la corrida horaria equivalen a `STALE_HOURS`, y no avanzan con la app cerrada. */
export const STALE_FAILED_RUNS = STALE_HOURS;

/** Tope de la recuperación de huecos desde la última recolección exitosa. */
export const MAX_GAP_BACKFILL_DAYS = 30;

/** Semanas de historial que alimentan la línea base de mediana+MAD (D4). */
export const BASELINE_WEEKS = 3;

/** Días de backfill al desplegar/primera corrida de una propiedad (D7). */
export const BACKFILL_DAYS = 14;

/** `now` interpretado en `timezone` — punto de partida de toda esta unidad. */
function nowInTz(now: Date, timezone: string): TZDate {
  return TZDate.tz(timezone, now.getTime());
}

/** Formatea un instante como el bucket `dateHour` de GA4 (`YYYYMMDDHH`) en la tz dada. */
export function formatDateHour(instant: Date | TZDate, timezone: string): string {
  const local = instant instanceof TZDate ? instant : TZDate.tz(timezone, instant.getTime());
  return format(local, 'yyyyMMddHH');
}

/** `YYYY-MM-DD` de un instante en la tz dada — formato que exige `dateRanges.startDate/endDate` de `runReport`. */
export function formatDateRangeDay(instant: Date | TZDate, timezone: string): string {
  const local = instant instanceof TZDate ? instant : TZDate.tz(timezone, instant.getTime());
  return format(local, 'yyyy-MM-dd');
}

/**
 * El último `dateHour` MADURO al momento de una corrida (D1/G2): la hora
 * actual en la tz de la propiedad, truncada a la hora, menos `MATURE_HOURS`.
 * Cualquier fila con `dateHour` posterior a este valor todavía puede seguir
 * llenándose en GA4 — el collector nunca la persiste ni el evaluador la
 * evalúa como caída (queda `sin_datos`, no `caido`).
 */
export function latestMatureDateHour(now: Date, timezone: string): string {
  const localNow = nowInTz(now, timezone);
  const matureInstant = subHours(startOfHour(localNow), MATURE_HOURS);
  return formatDateHour(matureInstant, timezone);
}

/**
 * Rango de días para el `runReport` horario de una corrida: "ayer + hoy" en
 * la tz de la propiedad — cubre siempre el corte de madurez aunque caiga
 * cerca de medianoche (ej. a la 01:00 local, las horas maduras de
 * `MATURE_HOURS=4` todavía pertenecen al día de ayer). El filtrado a "solo
 * maduras" pasa DESPUÉS, comparando cada `dateHour` de la respuesta contra
 * `latestMatureDateHour` — nunca acortando el propio `dateRange` pedido,
 * porque `dateRanges` no tiene granularidad de hora.
 */
export function hourlyRunDateRange(now: Date, timezone: string): { startDate: string; endDate: string } {
  const localNow = nowInTz(now, timezone);
  return {
    startDate: formatDateRangeDay(subDays(localNow, 1), timezone),
    endDate: formatDateRangeDay(localNow, timezone),
  };
}

/**
 * Rango de una corrida según la última exitosa: siembra inicial si nunca hubo;
 * si no, desde el día de la última hora que estaba madura entonces (como mínimo
 * ayer, como máximo `MAX_GAP_BACKFILL_DAYS` atrás), para no dejar huecos tras
 * tener la app cerrada.
 */
export function collectionDateRange(
  now: Date,
  timezone: string,
  lastCollectedAt: Date | null
): { startDate: string; endDate: string } {
  if (!lastCollectedAt) return backfillDateRange(now, timezone);
  const regular = hourlyRunDateRange(now, timezone);
  const since = formatDateRangeDay(subHours(lastCollectedAt, MATURE_HOURS), timezone);
  const oldest = formatDateRangeDay(subDays(nowInTz(now, timezone), MAX_GAP_BACKFILL_DAYS), timezone);
  // Fechas `yyyy-MM-dd`: el orden alfabético es el cronológico.
  const wanted = since < regular.startDate ? since : regular.startDate;
  return { startDate: wanted > oldest ? wanted : oldest, endDate: regular.endDate };
}

/** Lista los días (`YYYY-MM-DD`) del rango, hasta el de la última hora madura. */
export function expectedDays(range: { startDate: string; endDate: string }, now: Date, timezone: string): string[] {
  const mature = latestMatureDateHour(now, timezone);
  const lastDay = `${mature.slice(0, 4)}-${mature.slice(4, 6)}-${mature.slice(6, 8)}`;
  const days: string[] = [];
  // Aritmética de calendario en UTC: acá no intervienen husos ni horario de verano.
  const end = Date.parse(`${range.endDate}T00:00:00Z`);
  for (let cursor = Date.parse(`${range.startDate}T00:00:00Z`); cursor <= end; cursor += 24 * 3600_000) {
    const day = new Date(cursor).toISOString().slice(0, 10);
    if (day <= lastDay) days.push(day);
  }
  return days;
}

/** Rango de 7 días cerrado en el día de la última hora madura (G3/D6, 5ª auditoría) — para el census call semanal, que re-ranquea el top-N sin depender de "hoy" (inmaduro). */
export function censusDateRange(now: Date, timezone: string): { startDate: string; endDate: string } {
  const matureDay = parseDateHourDay(latestMatureDateHour(now, timezone), timezone);
  return { startDate: formatDateRangeDay(subDays(matureDay, 6), timezone), endDate: formatDateRangeDay(matureDay, timezone) };
}

/** Rango de `BACKFILL_DAYS` días para la siembra inicial de una propiedad recién mapeada (D7). */
export function backfillDateRange(now: Date, timezone: string): { startDate: string; endDate: string } {
  const localNow = nowInTz(now, timezone);
  return {
    startDate: formatDateRangeDay(subDays(localNow, BACKFILL_DAYS), timezone),
    endDate: formatDateRangeDay(localNow, timezone),
  };
}

/** Reconstruye una `TZDate` (medianoche local, en `timezone`) a partir del día de un `dateHour` (`YYYYMMDDHH`) — usado internamente para aritmética de días. */
function parseDateHourDay(dateHour: string, timezone: string): TZDate {
  const year = Number(dateHour.slice(0, 4));
  const month = Number(dateHour.slice(4, 6));
  const day = Number(dateHour.slice(6, 8));
  return new TZDate(year, month - 1, day, 0, 0, 0, timezone);
}

/**
 * `dateHour` (`YYYYMMDDHH`) menos `days` días, preservando la MISMA hora
 * (`HH`) — nunca la hora de "ahora" (`evaluator.ts` lo necesita para el
 * corte de la ventana de la línea base: sin esto, restar días a partir de
 * `now` en vez de a partir de la propia hora evaluada corta el límite en un
 * punto del día distinto al de las muestras que se están buscando,
 * excluyendo de la ventana una muestra real que sí debería entrar —
 * encontrado escribiendo el test de `recalculateBaselines`).
 */
export function dateHourNDaysBefore(dateHour: string, days: number, timezone: string): string {
  const day = parseDateHourDay(dateHour, timezone);
  const hour = Number(dateHour.slice(8, 10));
  const instant = new TZDate(subDays(day, days).getTime() + hour * 3600_000, timezone);
  return formatDateHour(instant, timezone);
}

/**
 * `dateHour` (`YYYYMMDDHH`) menos `hours` horas — a diferencia de
 * `dateHourNDaysBefore` (que preserva la hora-del-día a propósito para la
 * ventana de la línea base), esta resta horas corridas: la usa la vista de
 * tendencia de Fase 3 (`ga4/views.ts`) para acotar una serie de las últimas
 * N horas, donde SÍ importa cada hora intermedia, no solo el mismo slot.
 */
export function dateHourNHoursBefore(dateHour: string, hours: number, timezone: string): string {
  const year = Number(dateHour.slice(0, 4));
  const month = Number(dateHour.slice(4, 6));
  const day = Number(dateHour.slice(6, 8));
  const hour = Number(dateHour.slice(8, 10));
  const instant = subHours(new TZDate(year, month - 1, day, hour, 0, 0, timezone), hours);
  return formatDateHour(instant, timezone);
}

/**
 * Día-de-semana (0=domingo..6=sábado) y hora (0-23) de un `dateHour`
 * (`YYYYMMDDHH`) — pura aritmética de calendario sobre el string, sin volver
 * a tocar tz: el `dateHour` YA es la fecha/hora de pared local, el
 * día-de-semana de una fecha de pared no depende de en qué huso se calculó.
 */
export function dayOfWeekAndHourFromDateHour(dateHour: string): { dayOfWeek: number; hour: number } {
  const year = Number(dateHour.slice(0, 4));
  const month = Number(dateHour.slice(4, 6));
  const day = Number(dateHour.slice(6, 8));
  const hour = Number(dateHour.slice(8, 10));
  const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { dayOfWeek, hour };
}

/** `true` si `dateHour` (`YYYYMMDDHH`) ya maduró para la corrida actual (D1/G2). */
export function isMatureDateHour(dateHour: string, now: Date, timezone: string): boolean {
  return dateHour <= latestMatureDateHour(now, timezone);
}

/** Lista todos los `dateHour` (`YYYYMMDDHH`, maduros) entre `startDay`/`endDay` (`YYYY-MM-DD`) de un `hourlyRunDateRange`/`backfillDateRange`, en la tz dada — usado para el relleno de ceros (10.1.5 del plan: ausencia ≠ caída). */
export function expectedMatureDateHours(
  range: { startDate: string; endDate: string },
  now: Date,
  timezone: string
): string[] {
  // Por componentes y no desde un string: `new TZDate('…T00:00:00', tz)` lo
  // interpreta en el huso del EQUIPO y corre el rango cuando difiere del de la
  // propiedad (rellenaba con ceros horas que el reporte no había pedido).
  const wallClock = (day: string, hour: number) => {
    const [year, month, date] = day.split('-').map(Number) as [number, number, number];
    return new TZDate(year, month - 1, date, hour, 0, 0, timezone);
  };
  const start = wallClock(range.startDate, 0);
  const end = wallClock(range.endDate, 23);
  const hours = new Set<string>();
  for (let cursor = start; cursor.getTime() <= end.getTime(); cursor = new TZDate(cursor.getTime() + 3600_000, timezone)) {
    const dateHour = formatDateHour(cursor, timezone);
    if (isMatureDateHour(dateHour, now, timezone)) hours.add(dateHour);
  }
  return [...hours];
}
