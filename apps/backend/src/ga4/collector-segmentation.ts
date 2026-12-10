/**
 * Calls 2 y 3 del colector de GA4 (Fase 6): métricas diarias de la propiedad y segmentación de eventos.
 */
import { childLogger } from '../lib/logger.js';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4MetricsPropertyDaily, ga4EventParamsHourly } from '../db/schema.js';
import { type Ga4PropertyMapping, type Ga4PropertyQuotaSnapshot } from './property-mapping.js';
import { expectedDays, expectedMatureDateHours } from './time.js';
import { RETRY_OPTIONS, UPSERT_CHUNK_SIZE, chunk, runFullReport, byKey, extractPropertyQuota, dataStateFromReport } from './collector-report.js';

const log = childLogger('ga4.collector');

// ── Fase 6: Call 2 y Call 3 ────────────────────────────────────────────────

/** Fase 6, Call 2 — métricas agregadas por propiedad por día. */
export interface Ga4DailyMetricsRow {
  date: string; // YYYY-MM-DD
  activeUsers: number;
  sessions: number;
  totalRevenue: number;
  conversions: number;
}

/** Fase 6, Call 3 — event counts por segmentación por hora. */
export interface Ga4SegmentationRow {
  horaLocal: string;
  eventName: string;
  deviceCategory: string;
  platform: string;
  count: number;
}

// ── Fase 6: Call 2 — métricas agregadas por propiedad por día ───────────────

/**
 * Fase 6 Call 2 — `runReport` con `dimensions: ['date']`,
 * `metrics: ['activeUsers', 'sessions', 'totalRevenue', 'conversions']`.
 * Retorna las filas listas para upsert sin persistir, ordenadas por fecha y con
 * en cero los días que GA4 omite.
 */
export async function fetchDailyMetrics(
  mapping: Ga4PropertyMapping,
  dateRange: { startDate: string; endDate: string },
  now: Date = new Date()
): Promise<{ rows: Ga4DailyMetricsRow[]; propertyQuota?: Ga4PropertyQuotaSnapshot }> {
  const { report, propertyQuota } = await runFullReport(
    {
      propertyId: mapping.ga4PropertyId,
      dateRanges: [dateRange],
      dimensions: ['date'],
      metrics: ['activeUsers', 'sessions', 'totalRevenue', 'conversions'],
      keepEmptyRows: true,
    },
    {
      ...RETRY_OPTIONS,
      onFailedAttempt: (error) =>
        log.warn({ alias: mapping.propertyAlias, attempt: error.attemptNumber }, 'reintentando runReport de GA4 (Call 2 — métricas diarias)'),
    }
  );

  const rows: Ga4DailyMetricsRow[] = [];
  for (const dimensionRow of report.rows ?? []) {
    // La dimensión `date` llega como YYYYMMDD; la tabla, la vista y la ruta usan YYYY-MM-DD.
    const date = dimensionRow.dimensionValues?.[0]?.value?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    if (!date) continue;
    rows.push({
      date,
      activeUsers: Number(dimensionRow.metricValues?.[0]?.value ?? 0),
      sessions: Number(dimensionRow.metricValues?.[1]?.value ?? 0),
      totalRevenue: Number(dimensionRow.metricValues?.[2]?.value ?? 0),
      conversions: Number(dimensionRow.metricValues?.[3]?.value ?? 0),
    });
  }

  const present = new Set(rows.map((row) => row.date));
  for (const date of expectedDays(dateRange, now, mapping.timezone)) {
    if (!present.has(date)) rows.push({ date, activeUsers: 0, sessions: 0, totalRevenue: 0, conversions: 0 });
  }
  rows.sort(byKey((row) => row.date));

  return { rows, propertyQuota: extractPropertyQuota(propertyQuota) };
}

export async function upsertDailyMetricsRows(alias: string, rows: Ga4DailyMetricsRow[]): Promise<void> {
  if (rows.length === 0) return;
  const now = new Date();
  for (const batch of chunk(rows, UPSERT_CHUNK_SIZE)) {
    await db
      .insert(ga4MetricsPropertyDaily)
      .values(
        batch.map((row) => ({
          propertyAlias: alias,
          date: row.date,
          activeUsers: row.activeUsers,
          sessions: row.sessions,
          totalRevenue: row.totalRevenue,
          conversions: row.conversions,
          createdAt: now,
        }))
      )
      .onConflictDoUpdate({
        target: [ga4MetricsPropertyDaily.propertyAlias, ga4MetricsPropertyDaily.date],
        set: {
          activeUsers: sql`excluded.active_users`,
          sessions: sql`excluded.sessions`,
          totalRevenue: sql`excluded.total_revenue`,
          conversions: sql`excluded.conversions`,
        },
      });
  }
}

// ── Fase 6: Call 3 — event counts por segmentación ─────────────────────────

/**
 * Fase 6 Call 3 — `runReport` con `dimensions: ['dateHour', 'eventName',
 * 'deviceCategory', 'platform']`, `metrics: ['eventCount']`.
 * Cardinalidad máxima: top-N(30) × horas_maduras(24) × device(3) × platform(3)
 * ≈ 6,480 filas por propiedad por corrida.
 */
export async function fetchEventSegmentation(
  mapping: Ga4PropertyMapping,
  dateRange: { startDate: string; endDate: string },
  eventNames: string[],
  now: Date
): Promise<{ rows: Ga4SegmentationRow[]; propertyQuota?: Ga4PropertyQuotaSnapshot }> {
  if (eventNames.length === 0) return { rows: [] };
  const { report, propertyQuota } = await runFullReport(
    {
      propertyId: mapping.ga4PropertyId,
      dateRanges: [dateRange],
      dimensions: ['dateHour', 'eventName', 'deviceCategory', 'platform'],
      metrics: ['eventCount'],
      keepEmptyRows: true,
    },
    {
      ...RETRY_OPTIONS,
      onFailedAttempt: (error) =>
        log.warn(
          { alias: mapping.propertyAlias, attempt: error.attemptNumber },
          'reintentando runReport de GA4 (Call 3 — segmentación)'
        ),
    }
  );

  const eventNameSet = new Set(eventNames);
  const hasSampling = (report.metadata?.samplingMetadatas?.length ?? 0) > 0;
  const dataState = dataStateFromReport(hasSampling);

  const rows: Ga4SegmentationRow[] = [];
  for (const dimensionRow of report.rows ?? []) {
    const dateHour = dimensionRow.dimensionValues?.[0]?.value;
    const eventName = dimensionRow.dimensionValues?.[1]?.value;
    const deviceCategory = dimensionRow.dimensionValues?.[2]?.value;
    const platform = dimensionRow.dimensionValues?.[3]?.value;
    const count = Number(dimensionRow.metricValues?.[0]?.value ?? 0);
    if (!dateHour || !eventName || !eventNameSet.has(eventName) || !deviceCategory || !platform) continue;
    // Solo horas maduras
    if (dataState !== 'exact' && count === 0) continue;
    rows.push({ horaLocal: dateHour, eventName, deviceCategory, platform, count });
  }

  // Relleno de ceros: para cada (evento, hora madura) sin fila, crear filas 0
  // para cada combinación device×platform conocida
  const DEVICES = ['desktop', 'mobile', 'tablet'];
  const PLATFORMS = ['web', 'android', 'ios'];
  const expectedHours = expectedMatureDateHours(dateRange, now, mapping.timezone);
  const present = new Set(rows.map((r) => `${r.eventName}::${r.horaLocal}::${r.deviceCategory}::${r.platform}`));
  for (const eventName of eventNames) {
    for (const dateHour of expectedHours) {
      for (const device of DEVICES) {
        for (const platform of PLATFORMS) {
          const key = `${eventName}::${dateHour}::${device}::${platform}`;
          if (!present.has(key)) {
            rows.push({ horaLocal: dateHour, eventName, deviceCategory: device, platform, count: 0 });
          }
        }
      }
    }
  }
  rows.sort(byKey((row) => `${row.horaLocal} ${row.eventName}`));

  return { rows, propertyQuota: extractPropertyQuota(propertyQuota) };
}

export async function upsertSegmentationRows(alias: string, rows: Ga4SegmentationRow[]): Promise<void> {
  if (rows.length === 0) return;
  const now = new Date();
  for (const batch of chunk(rows, UPSERT_CHUNK_SIZE)) {
    await db
      .insert(ga4EventParamsHourly)
      .values(
        batch.map((row) => ({
          propertyAlias: alias,
          horaLocal: row.horaLocal,
          eventName: row.eventName,
          deviceCategory: row.deviceCategory,
          platform: row.platform,
          count: row.count,
          createdAt: now,
        }))
      )
      .onConflictDoUpdate({
        target: [
          ga4EventParamsHourly.propertyAlias,
          ga4EventParamsHourly.horaLocal,
          ga4EventParamsHourly.eventName,
          ga4EventParamsHourly.deviceCategory,
          ga4EventParamsHourly.platform,
        ],
        set: { count: sql`excluded.count` },
      });
  }
}
