/**
 * Estado de salud que acompaña a cada fila del Catálogo (`GET /api/catalog`,
 * `GET /api/properties/:alias/catalog`): estado de una palabra, última
 * validación en vivo, frecuencia y si está en la cola.
 */
import type { CatalogRow } from '../query.js';
import { effectiveFrequencyHours } from './schedule.js';
import { isCorrectionPublished } from '../config-fingerprint.js';
import { resolveEventStatus, type EventStatus } from './status.js';
import { getResults, listPropertyFrequencies, listStates, type ValidationResultRow } from './store.js';

export interface CatalogEventHealth {
  status: EventStatus;
  /** La validación pasó después de una caída en GA4: probablemente fue una falsa alarma. */
  possibleFalseAlarm: boolean;
  /** Motivo en lenguaje simple del último intento (o la nota de falsa alarma). */
  reason: string | null;
  /** Resultado del último intento, incluido `unavailable` (no se pudo determinar). */
  lastAttemptOutcome: ValidationResultRow['outcome'] | null;
  lastOutcome: 'passed' | 'failed' | null;
  lastValidatedAt: Date | null;
  lastAttemptAt: Date | null;
  lastCheckedVia: ValidationResultRow['checkedVia'];
  /** Frecuencia con la que se valida (la propia o la de la propiedad). */
  frequencyHours: number;
  /** Frecuencia propia del evento, si tiene una. */
  frequencyOverride: number | null;
  ga4Status: 'normal' | 'degradado' | 'caido' | 'sin_datos' | null;
  queued: boolean;
  correctionStartedAt: Date | null;
}

export type CatalogRowWithHealth = CatalogRow & { health: CatalogEventHealth | null };

const FALSE_ALARM_NOTE =
  'La validación en el sitio pasó después de la caída en GA4, así que puede ser una falsa alarma. Por ejemplo, llegaron menos visitas.';

export async function attachHealth(rows: CatalogRow[], now: Date = new Date()): Promise<CatalogRowWithHealth[]> {
  const active = rows.filter((row) => row.status === 'active');
  const [states, frequencies] = await Promise.all([
    listStates(active.map((row) => row.id)),
    listPropertyFrequencies([...new Set(active.map((row) => row.propertyAlias))]),
  ]);
  const results = await getResults(
    [...states.values()].map((state) => state.lastResultId).filter((id): id is string => Boolean(id))
  );

  return rows.map((row) => {
    if (row.status !== 'active') return { ...row, health: null };
    const state = states.get(row.id);
    const lastResult = state?.lastResultId ? (results.get(state.lastResultId) ?? null) : null;
    const resolved = resolveEventStatus({
      publishedAt: row.publishedAt,
      correctionStartedAt: state?.correctionStartedAt ?? null,
      correctionPublished: isCorrectionPublished(row, state?.correctionBaseline ?? null),
      lastOutcome: state?.lastOutcome ?? null,
      lastValidatedAt: state?.lastValidatedAt ?? null,
      ga4Status: state?.ga4Status ?? null,
      ga4DropDetectedAt: state?.ga4DropDetectedAt ?? null,
      now,
    });
    return {
      ...row,
      health: {
        status: resolved.status,
        possibleFalseAlarm: resolved.possibleFalseAlarm,
        reason: resolved.possibleFalseAlarm ? FALSE_ALARM_NOTE : (lastResult?.reason ?? null),
        lastAttemptOutcome: lastResult?.outcome ?? null,
        lastOutcome: state?.lastOutcome ?? null,
        lastValidatedAt: state?.lastValidatedAt ?? null,
        lastAttemptAt: state?.lastAttemptAt ?? null,
        lastCheckedVia: lastResult?.checkedVia ?? null,
        frequencyHours: effectiveFrequencyHours(state?.frequencyHours, frequencies.get(row.propertyAlias)),
        frequencyOverride: state?.frequencyHours ?? null,
        ga4Status: state?.ga4Status ?? null,
        queued: Boolean(state?.queuedAt),
        correctionStartedAt: state?.correctionStartedAt ?? null,
      },
    };
  });
}
