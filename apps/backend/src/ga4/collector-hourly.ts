/**
 * Call 1 del colector de GA4: conteo de eventos por hora, con relleno de ceros y upsert por lotes.
 */
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4MetricsHourly } from '../db/schema.js';
import { type Ga4PropertyMapping, type Ga4PropertyQuotaSnapshot } from './property-mapping.js';
import { expectedMatureDateHours } from './time.js';
import { childLogger } from '../lib/logger.js';
import { RETRY_OPTIONS, UPSERT_CHUNK_SIZE, chunk, runFullReport, byKey, extractPropertyQuota, dataStateFromReport } from './collector-report.js';

const log = childLogger('ga4.collector');

export interface Ga4HourlyRow {
  eventName: string;
  hora_local: string;
  count: number;
  dataState: 'exact' | 'approx' | 'partial';
  samplingSpaceSize: number | null;
}

/**
 * Corre el `runReport` de una propiedad para el rango dado, filtra a horas
 * maduras y devuelve las filas listas para upsert — SIN persistir todavía
 * (lo hace el caller, que además decide si es la corrida horaria normal o el
 * backfill inicial).
 */
export async function fetchHourlyRows(
  mapping: Ga4PropertyMapping,
  dateRange: { startDate: string; endDate: string },
  eventNames: string[],
  now: Date
): Promise<{ rows: Ga4HourlyRow[]; propertyQuota?: Ga4PropertyQuotaSnapshot }> {
  if (eventNames.length === 0) return { rows: [] };
  const { report, propertyQuota } = await runFullReport(
    {
      propertyId: mapping.ga4PropertyId,
      dateRanges: [dateRange],
      dimensions: ['dateHour', 'eventName'],
      metrics: ['eventCount'],
      keepEmptyRows: true,
    },
    {
      ...RETRY_OPTIONS,
      onFailedAttempt: (error) => log.warn({ alias: mapping.propertyAlias, attempt: error.attemptNumber }, 'reintentando runReport de GA4'),
    }
  );

  const eventNameSet = new Set(eventNames);
  const hasSampling = (report.metadata?.samplingMetadatas?.length ?? 0) > 0;
  const dataState = dataStateFromReport(hasSampling);
  const samplingSpaceSize = report.metadata?.samplingMetadatas?.[0]?.samplingSpaceSize
    ? Number(report.metadata.samplingMetadatas[0].samplingSpaceSize)
    : null;

  const rows: Ga4HourlyRow[] = [];
  for (const dimensionRow of report.rows ?? []) {
    const dateHour = dimensionRow.dimensionValues?.[0]?.value;
    const eventName = dimensionRow.dimensionValues?.[1]?.value;
    const count = Number(dimensionRow.metricValues?.[0]?.value ?? 0);
    if (!dateHour || !eventName || !eventNameSet.has(eventName)) continue;
    rows.push({ eventName, hora_local: dateHour, count, dataState, samplingSpaceSize });
  }

  // Relleno de ceros (10.1.5 del plan: ausencia ≠ caída) — toda combinación
  // (evento consultado, hora madura esperada) que GA4 no devolvió (evento
  // never-fired esa hora) se persiste igual en 0, nunca se deja "sin fila".
  const expectedHours = expectedMatureDateHours(dateRange, now, mapping.timezone);
  const present = new Set(rows.map((row) => `${row.eventName}::${row.hora_local}`));
  for (const eventName of eventNames) {
    for (const dateHour of expectedHours) {
      const key = `${eventName}::${dateHour}`;
      if (!present.has(key)) {
        rows.push({ eventName, hora_local: dateHour, count: 0, dataState: 'exact', samplingSpaceSize: null });
      }
    }
  }
  // GA4 no ordena las filas por fecha.
  rows.sort(byKey((row) => `${row.hora_local} ${row.eventName}`));

  return { rows, propertyQuota: extractPropertyQuota(propertyQuota) };
}

export async function upsertHourlyRows(alias: string, rows: Ga4HourlyRow[]): Promise<void> {
  if (rows.length === 0) return;
  const now = new Date();
  for (const batch of chunk(rows, UPSERT_CHUNK_SIZE)) {
    await db
      .insert(ga4MetricsHourly)
      .values(
        batch.map((row) => ({
          propertyAlias: alias,
          horaLocal: row.hora_local,
          eventName: row.eventName,
          count: row.count,
          dataState: row.dataState,
          samplingSpaceSize: row.samplingSpaceSize,
          createdAt: now,
        }))
      )
      .onConflictDoUpdate({
        target: [ga4MetricsHourly.propertyAlias, ga4MetricsHourly.horaLocal, ga4MetricsHourly.eventName],
        set: {
          count: sql`excluded.count`,
          dataState: sql`excluded.data_state`,
          samplingSpaceSize: sql`excluded.sampling_space_size`,
        },
      });
  }
}
