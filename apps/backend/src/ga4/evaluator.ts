/**
 * Evaluador de salud — Fase 2 (D4/D6/9.6). Dos
 * responsabilidades separadas:
 *
 * 1. `recalculateBaselines`: mediana + MAD por (propiedad, evento,
 *    día-de-semana, hora) de las últimas `BASELINE_WEEKS` semanas de horas
 *    MADURAS — sobrescribe `ga4_metrics_baselines` en cada corrida (nunca
 *    acumula su propio historial, las horas fuente ya viven en
 *    `ga4_metrics_hourly` con su propia retención).
 * 2. `evaluatePropertyHealth`: para la última hora madura, compara el
 *    conteo real contra esa línea base y devuelve el estado por evento —
 *    `sin_datos` (warm-up, evento never-fired, o fuera de set por
 *    capacidad, D6) / `normal` / `degradado` / `caido`, más
 *    `anomalousRise: boolean` (D4/9.6). `sin_datos` nunca es `caido`.
 *
 * **Umbrales `degradado` vs. `caido`** (el plan fija 1.5×MAD para el umbral
 * general y para `anomalousRise`, pero no da un segundo número para separar
 * "degradado" de "caído" — decisión de esta implementación, documentada):
 * por debajo de `median − 1.5×MAD` es `degradado`; por debajo de
 * `median − 3×MAD` (o un conteo de 0 con mediana positiva) es `caido`. El
 * piso de `MAD` (`MIN_MAD_FLOOR_RATIO`) evita falsos positivos cuando un
 * evento tiene un volumen tan estable que su MAD histórico es 0 — sin piso,
 * cualquier caída mínima dispararía `caido` de inmediato.
 */
import { and, eq, gte, lt, inArray } from 'drizzle-orm';
import { median, medianAbsoluteDeviation } from 'simple-statistics';
import { db } from '../db/client.js';
import { ga4MetricsHourly, ga4MetricsBaselines } from '../db/schema.js';
import { computeMonitoredEventSet } from './collector.js';
import { BASELINE_WEEKS, latestMatureDateHour, dayOfWeekAndHourFromDateHour, dateHourNDaysBefore } from './time.js';
import type { Ga4PropertyMapping } from './property-mapping.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('ga4.evaluator');

const BASELINE_LOOKBACK_DAYS = BASELINE_WEEKS * 7;
export const DEGRADED_MAD_MULTIPLIER = 1.5;
export const SEVERE_MAD_MULTIPLIER = 3;
/** Piso mínimo de MAD como fracción de la mediana — ver el comentario del módulo. */
const MIN_MAD_FLOOR_RATIO = 0.1;

export type EventHealthStatus = 'sin_datos' | 'normal' | 'degradado' | 'caido';

export interface EventBaseline {
  median: number;
  mad: number;
  n: number;
}

export interface EventHealthResult {
  eventName: string;
  dateHour: string;
  count: number;
  status: EventHealthStatus;
  anomalousRise: boolean;
  baseline: EventBaseline | null;
  /** `true` si este evento es candidato (catálogo/Knowledge) pero no entró al `runReport` de esta corrida por el cap de top-N (D6) — siempre `sin_datos`, nunca `caido`. */
  outOfSetByCapacity: boolean;
}

/**
 * Recalcula y sobrescribe `ga4_metrics_baselines` para `eventNames` de una
 * propiedad — mediana+MAD por (evento, día-de-semana, hora) de las últimas
 * `BASELINE_WEEKS` semanas MADURAS. Sin fila resultante para una combinación
 * = sin muestras todavía (el evaluador lo trata como warm-up, `sin_datos`).
 */
export async function recalculateBaselines(mapping: Ga4PropertyMapping, eventNames: string[], now: Date): Promise<void> {
  if (eventNames.length === 0) return;
  const matureHour = latestMatureDateHour(now, mapping.timezone);
  // Cutoff calculado a partir de `matureHour` (nunca de `now`): preserva la
  // misma hora-del-día que se está evaluando, así la ventana de
  // `BASELINE_WEEKS` semanas atrás no corta una muestra real por un
  // desfase de horas dentro del mismo día (ver `dateHourNDaysBefore`).
  // Límite superior EXCLUSIVO (`lt`, no `lte`): la propia hora que se va a
  // evaluar nunca puede ser parte de su propia línea base — solo semanas
  // ANTERIORES.
  const cutoff = dateHourNDaysBefore(matureHour, BASELINE_LOOKBACK_DAYS, mapping.timezone);

  const rows = await db
    .select({ eventName: ga4MetricsHourly.eventName, horaLocal: ga4MetricsHourly.horaLocal, count: ga4MetricsHourly.count })
    .from(ga4MetricsHourly)
    .where(
      and(
        eq(ga4MetricsHourly.propertyAlias, mapping.propertyAlias),
        inArray(ga4MetricsHourly.eventName, eventNames),
        gte(ga4MetricsHourly.horaLocal, cutoff),
        lt(ga4MetricsHourly.horaLocal, matureHour)
      )
    );

  const groups = new Map<string, { eventName: string; dayOfWeek: number; hour: number; counts: number[] }>();
  for (const row of rows) {
    const { dayOfWeek, hour } = dayOfWeekAndHourFromDateHour(row.horaLocal);
    const key = `${row.eventName}::${dayOfWeek}::${hour}`;
    const group = groups.get(key) ?? { eventName: row.eventName, dayOfWeek, hour, counts: [] };
    group.counts.push(row.count);
    groups.set(key, group);
  }

  const now2 = new Date();
  for (const group of groups.values()) {
    const medianValue = median(group.counts);
    const madValue = medianAbsoluteDeviation(group.counts);
    await db
      .insert(ga4MetricsBaselines)
      .values({
        propertyAlias: mapping.propertyAlias,
        eventName: group.eventName,
        dayOfWeek: group.dayOfWeek,
        hour: group.hour,
        median: medianValue,
        mad: madValue,
        n: group.counts.length,
        updatedAt: now2,
      })
      .onConflictDoUpdate({
        target: [
          ga4MetricsBaselines.propertyAlias,
          ga4MetricsBaselines.eventName,
          ga4MetricsBaselines.dayOfWeek,
          ga4MetricsBaselines.hour,
        ],
        set: { median: medianValue, mad: madValue, n: group.counts.length, updatedAt: now2 },
      });
  }
  log.info({ alias: mapping.propertyAlias, groups: groups.size }, 'líneas base de GA4 recalculadas');
}

/** Compara `count` contra `baseline` — `null`/`n < BASELINE_WEEKS` es warm-up (D4): `sin_datos`, nunca `caido`. */
export function evaluateEventHealth(
  count: number,
  baseline: EventBaseline | null
): { status: EventHealthStatus; anomalousRise: boolean } {
  if (!baseline || baseline.n < BASELINE_WEEKS) {
    return { status: 'sin_datos', anomalousRise: false };
  }
  const madFloor = Math.max(baseline.mad, baseline.median * MIN_MAD_FLOOR_RATIO, 0.01);
  const degradedThreshold = baseline.median - DEGRADED_MAD_MULTIPLIER * madFloor;
  const severeThreshold = Math.max(0, baseline.median - SEVERE_MAD_MULTIPLIER * madFloor);
  const anomalousRise = count > baseline.median + DEGRADED_MAD_MULTIPLIER * madFloor;

  let status: EventHealthStatus;
  // Con mediana 0 (horas nocturnas, eventos de poco volumen) no hay caída
  // posible: un 0 es lo normal, no una alerta crítica.
  if (baseline.median <= 0) {
    status = 'normal';
  } else if (count <= severeThreshold || count === 0) {
    status = 'caido';
  } else if (count < degradedThreshold) {
    status = 'degradado';
  } else {
    status = 'normal';
  }
  return { status, anomalousRise };
}

/** Salud de TODOS los candidatos de una propiedad para la última hora madura — incluye los excluidos por el cap de top-N (`outOfSetByCapacity: true`, siempre `sin_datos`). */
export async function evaluatePropertyHealth(mapping: Ga4PropertyMapping, now: Date = new Date()): Promise<EventHealthResult[]> {
  const { candidates, queried } = await computeMonitoredEventSet(mapping, now);
  if (candidates.length === 0) return [];
  const matureHour = latestMatureDateHour(now, mapping.timezone);
  const { dayOfWeek, hour } = dayOfWeekAndHourFromDateHour(matureHour);
  const queriedSet = new Set(queried);

  const [countRows, baselineRows] = await Promise.all([
    queried.length > 0
      ? db
          .select({ eventName: ga4MetricsHourly.eventName, count: ga4MetricsHourly.count })
          .from(ga4MetricsHourly)
          .where(
            and(
              eq(ga4MetricsHourly.propertyAlias, mapping.propertyAlias),
              eq(ga4MetricsHourly.horaLocal, matureHour),
              inArray(ga4MetricsHourly.eventName, queried)
            )
          )
      : Promise.resolve([]),
    queried.length > 0
      ? db
          .select()
          .from(ga4MetricsBaselines)
          .where(
            and(
              eq(ga4MetricsBaselines.propertyAlias, mapping.propertyAlias),
              eq(ga4MetricsBaselines.dayOfWeek, dayOfWeek),
              eq(ga4MetricsBaselines.hour, hour),
              inArray(ga4MetricsBaselines.eventName, queried)
            )
          )
      : Promise.resolve([]),
  ]);

  const countByEvent = new Map(countRows.map((row) => [row.eventName, row.count]));
  const baselineByEvent = new Map(baselineRows.map((row) => [row.eventName, { median: row.median, mad: row.mad, n: row.n }]));

  return candidates.map((eventName) => {
    if (!queriedSet.has(eventName)) {
      return {
        eventName,
        dateHour: matureHour,
        count: 0,
        status: 'sin_datos' as const,
        anomalousRise: false,
        baseline: null,
        outOfSetByCapacity: true,
      };
    }
    const count = countByEvent.get(eventName) ?? 0;
    const baseline = baselineByEvent.get(eventName) ?? null;
    const { status, anomalousRise } = evaluateEventHealth(count, baseline);
    return { eventName, dateHour: matureHour, count, status, anomalousRise, baseline, outOfSetByCapacity: false };
  });
}
