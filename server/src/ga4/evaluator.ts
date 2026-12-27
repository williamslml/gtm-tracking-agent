/** Compara un conteo con lo habitual del evento (mediana y desviación absoluta mediana). */
import { median, medianAbsoluteDeviation } from 'simple-statistics';
import { BASELINE_PERIODS } from './time.js';

export const DEGRADED_MAD_MULTIPLIER = 1.5;
export const SEVERE_MAD_MULTIPLIER = 3;
/** Piso de variación: con un historial muy estable, un cambio mínimo no es una anomalía. */
const MIN_MAD_FLOOR_RATIO = 0.1;

export type EventHealthStatus = 'sin_datos' | 'normal' | 'degradado' | 'caido';

export interface EventBaseline {
  median: number;
  mad: number;
  n: number;
}

export const baselineOf = (counts: number[]): EventBaseline | null =>
  counts.length === 0 ? null : { median: median(counts), mad: medianAbsoluteDeviation(counts), n: counts.length };

export function evaluateEventHealth(count: number, baseline: EventBaseline | null): { status: EventHealthStatus; anomalousRise: boolean } {
  if (!baseline || baseline.n < BASELINE_PERIODS) return { status: 'sin_datos', anomalousRise: false };
  const madFloor = Math.max(baseline.mad, baseline.median * MIN_MAD_FLOOR_RATIO, 0.01);
  const degradedThreshold = baseline.median - DEGRADED_MAD_MULTIPLIER * madFloor;
  const severeThreshold = Math.max(0, baseline.median - SEVERE_MAD_MULTIPLIER * madFloor);
  const anomalousRise = count > baseline.median + DEGRADED_MAD_MULTIPLIER * madFloor;
  if (baseline.median <= 0) return { status: 'normal', anomalousRise };
  if (count <= severeThreshold || count === 0) return { status: 'caido', anomalousRise };
  return { status: count < degradedThreshold ? 'degradado' : 'normal', anomalousRise };
}
