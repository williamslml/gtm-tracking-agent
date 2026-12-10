/**
 * Vistas del Monitoreo GA4 — Fase 3 (sección 5 "Health status + dashboard").
 * Arma, server-side, los datos que consumen
 * TANTO el dashboard (`GET .../ga4/health`) COMO, en Fase 5, el chat de
 * métricas (que lee este mismo resumen vía la misma ruta, sin tool MCP
 * nueva — ver G4). Funciones puras sobre lo que ya calcula el evaluador de
 * Fase 2 (`evaluatePropertyHealth`) — este módulo nunca vuelve a tocar
 * `googleapis` ni la GA4 Data API directamente.
 *
 * `severityForEventHealth` es la ÚNICA fuente del mapeo salud→severidad
 * (9.6 del plan): la reusa tanto la vista del dashboard como, más adelante,
 * el motor de alertas de Fase 4 — nunca dos copias del mismo mapeo.
 */
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4MetricsHourly, ga4MetricsPropertyDaily, ga4EventParamsHourly } from '../db/schema.js';
import { evaluatePropertyHealth, type EventHealthStatus } from './evaluator.js';
import { STALE_HOURS, latestMatureDateHour, dateHourNDaysBefore, dateHourNHoursBefore } from './time.js';
import type { Ga4PropertyMapping, Ga4MappingState } from './property-mapping.js';

/**
 * Severidad de alerta (9.6): `caido`→`critical`, `degradado`→`attention`,
 * `normal ∧ anomalousRise`→`growth`, `normal`→`normal`. `sin_datos` no tiene
 * severidad (`null`) — nunca se alerta ni se cuenta como `normal` (evita que
 * un evento fuera de set por capacidad, o en warm-up, infle el conteo de
 * "todo bien").
 */
export type Ga4AlertSeverity = 'critical' | 'attention' | 'growth' | 'normal';

export function severityForEventHealth(status: EventHealthStatus, anomalousRise: boolean): Ga4AlertSeverity | null {
  if (status === 'sin_datos') return null;
  if (status === 'caido') return 'critical';
  if (status === 'degradado') return 'attention';
  return anomalousRise ? 'growth' : 'normal';
}

export interface Ga4EventKpi {
  eventName: string;
  count: number;
  /** Mismo (día-de-semana, hora) pero de la semana anterior — "período previo homólogo", ver sección 5 Fase 3 del plan. Distinto de la línea base estadística del evaluador (esa ya decide `status`); esto es el número crudo que el humano lee como "tendencia". */
  previousCount: number;
  /** `null` cuando `previousCount` es 0 (variación % no definida, nunca se divide por cero). */
  variationPct: number | null;
  status: EventHealthStatus;
  anomalousRise: boolean;
  severity: Ga4AlertSeverity | null;
  /** Nunca entró al `runReport` de esta corrida por el cap de top-N (D6) — visible igual, nunca oculto. */
  outOfSetByCapacity: boolean;
}

export interface Ga4PropertyHealthView {
  propertyAlias: string;
  /** Estado del VÍNCULO GTM↔GA4 (ancla 8) — capa independiente del estado por evento (9.6, nunca se mezclan). */
  linkState: Ga4MappingState;
  dateHour: string;
  /** El collector no escribió una fila fresca en > STALE_HOURS, o nunca corrió todavía para esta propiedad — señal operativa (D5), no confundir con `linkState`. */
  collectorStale: boolean;
  events: Ga4EventKpi[];
}

export const TREND_SERIES_HOURS = 48;

export interface Ga4TrendPoint {
  dateHour: string;
  count: number;
}

/**
 * Serie de las últimas `hours` horas maduras de UN evento — a diferencia del
 * KPI puntual de `buildPropertyHealthView` (hora actual vs. mismo slot hace
 * 7 días), esto es lo que alimenta el gráfico de tendencia del dashboard
 * (`MonitoringAreaChart`, `apps/frontend/components/charts/`). Se pide
 * bajo demanda (un evento a la vez, nunca los ~30 de golpe) para no
 * abultar la respuesta de `GET .../ga4/health`.
 */
export async function buildEventTrendSeries(
  mapping: Ga4PropertyMapping,
  eventName: string,
  now: Date = new Date(),
  hours: number = TREND_SERIES_HOURS
): Promise<Ga4TrendPoint[]> {
  const matureHour = latestMatureDateHour(now, mapping.timezone);
  const startHour = dateHourNHoursBefore(matureHour, hours, mapping.timezone);
  const rows = await db
    .select({ horaLocal: ga4MetricsHourly.horaLocal, count: ga4MetricsHourly.count })
    .from(ga4MetricsHourly)
    .where(
      and(
        eq(ga4MetricsHourly.propertyAlias, mapping.propertyAlias),
        eq(ga4MetricsHourly.eventName, eventName),
        gte(ga4MetricsHourly.horaLocal, startHour),
        lte(ga4MetricsHourly.horaLocal, matureHour)
      )
    )
    .orderBy(asc(ga4MetricsHourly.horaLocal));
  return rows.map((row) => ({ dateHour: row.horaLocal, count: row.count }));
}

export interface Ga4EventCountSummary {
  propertyAlias: string;
  eventName: string;
  startDate: string;
  endDate: string;
  totalCount: number;
  hourlyData: Ga4TrendPoint[];
}

/**
 * Conteo exacto de un evento para un rango de días del reporting timezone.
 * El chat de monitoreo usa esta vista para no confundir una ventana de horas
 * aproximada con un rango calendario solicitado por el usuario.
 */
export async function buildEventCountSummary(
  mapping: Ga4PropertyMapping,
  eventName: string,
  startDate: string,
  endDate: string
): Promise<Ga4EventCountSummary> {
  const startHour = `${startDate.replaceAll('-', '')}00`;
  const endHour = `${endDate.replaceAll('-', '')}23`;
  const rows = await db
    .select({ horaLocal: ga4MetricsHourly.horaLocal, count: ga4MetricsHourly.count })
    .from(ga4MetricsHourly)
    .where(
      and(
        eq(ga4MetricsHourly.propertyAlias, mapping.propertyAlias),
        eq(ga4MetricsHourly.eventName, eventName),
        gte(ga4MetricsHourly.horaLocal, startHour),
        lte(ga4MetricsHourly.horaLocal, endHour)
      )
    )
    .orderBy(asc(ga4MetricsHourly.horaLocal));

  return {
    propertyAlias: mapping.propertyAlias,
    eventName,
    startDate,
    endDate,
    totalCount: rows.reduce((total, row) => total + row.count, 0),
    hourlyData: rows.map((row) => ({ dateHour: row.horaLocal, count: row.count })),
  };
}

/** Vista completa de una propiedad para la última hora madura — la arma el dashboard (Fase 3) y, sin tool nueva, el chat (Fase 5, G4). */
export async function buildPropertyHealthView(
  mapping: Ga4PropertyMapping,
  now: Date = new Date()
): Promise<Ga4PropertyHealthView> {
  const health = await evaluatePropertyHealth(mapping, now);
  const matureHour = latestMatureDateHour(now, mapping.timezone);
  const previousHour = dateHourNDaysBefore(matureHour, 7, mapping.timezone);

  const queriedEventNames = health.filter((h) => !h.outOfSetByCapacity).map((h) => h.eventName);
  const previousRows =
    queriedEventNames.length > 0
      ? await db
          .select({ eventName: ga4MetricsHourly.eventName, count: ga4MetricsHourly.count })
          .from(ga4MetricsHourly)
          .where(
            and(
              eq(ga4MetricsHourly.propertyAlias, mapping.propertyAlias),
              eq(ga4MetricsHourly.horaLocal, previousHour),
              inArray(ga4MetricsHourly.eventName, queriedEventNames)
            )
          )
      : [];
  const previousByEvent = new Map(previousRows.map((row) => [row.eventName, row.count]));

  const events: Ga4EventKpi[] = health.map((result) => {
    const previousCount = previousByEvent.get(result.eventName) ?? 0;
    const variationPct = previousCount > 0 ? ((result.count - previousCount) / previousCount) * 100 : null;
    return {
      eventName: result.eventName,
      count: result.count,
      previousCount,
      variationPct,
      status: result.status,
      anomalousRise: result.anomalousRise,
      severity: severityForEventHealth(result.status, result.anomalousRise),
      outOfSetByCapacity: result.outOfSetByCapacity,
    };
  });

  const staleByTimestamp =
    !mapping.lastCollectedAt || now.getTime() - mapping.lastCollectedAt.getTime() > STALE_HOURS * 60 * 60 * 1000;

  return {
    propertyAlias: mapping.propertyAlias,
    linkState: mapping.state,
    dateHour: matureHour,
    collectorStale: mapping.state === 'disconnected' || staleByTimestamp,
    events,
  };
}

export interface Ga4OverviewEntry {
  propertyAlias: string;
  linkState: Ga4MappingState;
  collectorStale: boolean;
  dateHour: string;
  criticalCount: number;
  attentionCount: number;
  growthCount: number;
  outOfSetCount: number;
}

/** Resumen liviano por propiedad (conteos por severidad, sin el detalle de cada evento) — alimenta `GET /api/ga4/health` (cross-propiedad) y la tabla de estado del dashboard. */
export async function buildGa4Overview(
  mappings: Ga4PropertyMapping[],
  now: Date = new Date()
): Promise<Ga4OverviewEntry[]> {
  return Promise.all(
    mappings.map(async (mapping) => {
      const view = await buildPropertyHealthView(mapping, now);
      let criticalCount = 0;
      let attentionCount = 0;
      let growthCount = 0;
      let outOfSetCount = 0;
      for (const event of view.events) {
        if (event.outOfSetByCapacity) outOfSetCount += 1;
        if (event.severity === 'critical') criticalCount += 1;
        else if (event.severity === 'attention') attentionCount += 1;
        else if (event.severity === 'growth') growthCount += 1;
      }
      return {
        propertyAlias: view.propertyAlias,
        linkState: view.linkState,
        collectorStale: view.collectorStale,
        dateHour: view.dateHour,
        criticalCount,
        attentionCount,
        growthCount,
        outOfSetCount,
      };
    })
  );
}

// ── Fase 6: vistas de métricas y segmentación ───────────────────────────────

export interface PropertyMetricsSummary {
  propertyAlias: string;
  totalActiveUsers: number;
  totalSessions: number;
  totalRevenue: number;
  totalConversions: number;
  dailyData: {
    date: string;
    activeUsers: number;
    sessions: number;
    totalRevenue: number;
    conversions: number;
  }[];
}

/**
 * Fase 6 — lee `ga4_metrics_property_daily` para el rango dado.
 * Retorna métricas agregadas (users, sessions, revenue, conversions) y la
 * serie diaria para gráficos.
 */
export async function buildPropertyMetricsSummary(
  mapping: Ga4PropertyMapping,
  startDate: string,
  endDate: string
): Promise<PropertyMetricsSummary> {
  const rows = await db
    .select()
    .from(ga4MetricsPropertyDaily)
    .where(
      and(
        eq(ga4MetricsPropertyDaily.propertyAlias, mapping.propertyAlias),
        gte(ga4MetricsPropertyDaily.date, startDate),
        lte(ga4MetricsPropertyDaily.date, endDate)
      )
    )
    .orderBy(asc(ga4MetricsPropertyDaily.date));

  let totalActiveUsers = 0;
  let totalSessions = 0;
  let totalRevenue = 0;
  let totalConversions = 0;
  const dailyData = rows.map((row) => {
    totalActiveUsers += row.activeUsers;
    totalSessions += row.sessions;
    totalRevenue += row.totalRevenue;
    totalConversions += row.conversions;
    return {
      date: row.date,
      activeUsers: row.activeUsers,
      sessions: row.sessions,
      totalRevenue: row.totalRevenue,
      conversions: row.conversions,
    };
  });

  return {
    propertyAlias: mapping.propertyAlias,
    totalActiveUsers,
    totalSessions,
    totalRevenue,
    totalConversions,
    dailyData,
  };
}

export interface EventSegmentation {
  propertyAlias: string;
  eventName: string;
  byDevice: { name: string; count: number }[];
  byPlatform: { name: string; count: number }[];
}

/**
 * Fase 6 — lee `ga4_event_params_hourly` para el evento dado y retorna
 * segmentación por device y por platform.
 */
export async function buildEventSegmentation(
  mapping: Ga4PropertyMapping,
  eventName: string,
  hours: number
): Promise<EventSegmentation> {
  const now = new Date();
  const matureHour = latestMatureDateHour(now, mapping.timezone);
  const cutoffDateHour = dateHourNHoursBefore(matureHour, hours, mapping.timezone);
  const rows = await db
    .select()
    .from(ga4EventParamsHourly)
    .where(
      and(
        eq(ga4EventParamsHourly.propertyAlias, mapping.propertyAlias),
        eq(ga4EventParamsHourly.eventName, eventName),
        gte(ga4EventParamsHourly.horaLocal, cutoffDateHour)
      )
    );

  const deviceMap = new Map<string, number>();
  const platformMap = new Map<string, number>();
  for (const row of rows) {
    deviceMap.set(row.deviceCategory, (deviceMap.get(row.deviceCategory) ?? 0) + row.count);
    platformMap.set(row.platform, (platformMap.get(row.platform) ?? 0) + row.count);
  }

  const byDevice = [...deviceMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  const byPlatform = [...platformMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return { propertyAlias: mapping.propertyAlias, eventName, byDevice, byPlatform };
}
