/**
 * Monitoreo GA4 del sandbox: salud sembrada por evento y generadores deterministas para el dashboard.
 */
import type { Ga4EventSegmentation, Ga4EventStatus, Ga4OverviewEntry, Ga4PropertyHealth, Ga4PropertyMetrics, Ga4Severity, Ga4TrendPoint } from '../../hooks/use-ga4-monitoring';
import { DEMO_ALIAS_PRINCIPAL, DEMO_ALIAS_LANDING } from '../demo-seed';
import { state } from './store';

// ── Monitoreo GA4 del sandbox (GAP-1) ────────────────────────────────────────
// El sandbox no simula el pipeline (collector/evaluador/baselines/alertas),
// solo el dashboard que lo consume: un estado de salud sembrado por evento y
// generadores deterministas por (alias, evento, hora) — la refetch de 60s del
// dashboard repinta lo mismo, sin `Math.random`. Los eventos son del
// vocabulario del propio seed (catálogo/knowledge), nunca nombres ajenos.
// `previousCount` es el período homólogo (semana anterior, mismo slot) que el
// KPI del real muestra como "tendencia cruda" (ga4/views.ts: previousRow).
type DemoGa4Event = {
  eventName: string;
  count: number;
  previousCount: number;
  status: Ga4EventStatus;
  anomalousRise: boolean;
  outOfSetByCapacity: boolean;
};

type DemoGa4Property = {
  events: DemoGa4Event[];
};

const DEMO_GA4_PROPERTY_HEALTH: Record<string, DemoGa4Property> = {
  [DEMO_ALIAS_PRINCIPAL]: {
    // Cubre TODOS los badges del panel en una sola carga: 1 caído, 1 degradado,
    // 1 en alza (anomalousRise), 2 fuera de set por capacidad, 2 sin_datos.
    events: [
      { eventName: 'page_view', count: 8241, previousCount: 8010, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'view_item', count: 512, previousCount: 520, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'purchase', count: 149, previousCount: 143, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'login', count: 87, previousCount: 81, status: 'normal', anomalousRise: true, outOfSetByCapacity: false },
      { eventName: 'add_to_cart', count: 210, previousCount: 288, status: 'degradado', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'begin_checkout', count: 12, previousCount: 96, status: 'caido', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'generate_lead', count: 0, previousCount: 0, status: 'sin_datos', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'form_send', count: 0, previousCount: 0, status: 'sin_datos', anomalousRise: false, outOfSetByCapacity: true },
      { eventName: 'campaign_clicks', count: 0, previousCount: 0, status: 'sin_datos', anomalousRise: false, outOfSetByCapacity: true },
    ],
  },
  [DEMO_ALIAS_LANDING]: {
    // Badge "Todo normal" — la otra cara del panel (vínculo warning de mapeo).
    events: [
      { eventName: 'lead_calificado', count: 41, previousCount: 39, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'campaign_clicks', count: 128, previousCount: 120, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
      { eventName: 'form_send', count: 56, previousCount: 61, status: 'normal', anomalousRise: false, outOfSetByCapacity: false },
    ],
  },
};

/** Aviso estático y honesto del widget de chat del Monitoreo en sandbox — la
 * ÚNICA excepción del plan: la IA no se simula, el widget se ve, permite
 * escribir y responde local con este texto fijo. Definido acá (y no en el
 * componente) para que router y widget compartan una sola fuente de verdad. */
export const DEMO_MONITORING_CHAT_NOTICE =
  'El analista de monitoreo no está disponible en el modo demo. Revisa la salud del seguimiento en las tarjetas y gráficos de esta pantalla.';

/** Misma regla que `severityForEventHealth` (ga4/views.ts): `sin_datos` no
 * tiene severidad (nunca cuenta como "normal"); `caido→critical`,
 * `degradado→attention`, `normal ∧ anomalousRise→growth`. */
function severityForDemoEvent(status: Ga4EventStatus, anomalousRise: boolean): Ga4Severity {
  if (status === 'sin_datos') return null;
  if (status === 'caido') return 'critical';
  if (status === 'degradado') return 'attention';
  return anomalousRise ? 'growth' : 'normal';
}

/** `dateHour` de GA4 (`YYYYMMDDHH`) en tz local del navegador (simplificación
 * declarada — producción usa `ga4_property_mappings.timezone`). */
function toDemoDateHour(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}`;
}

/** Espejo de `latestMatureDateHour`/`MATURE_HOURS=4` (ga4/time.ts): la hora
 * actual truncada a la hora, menos 4. Cualquier dato posterior sigue siendo
 * inmaduro en GA4 — mismo corte que el collector/evaluador reales. */
function latestMatureDemoDateHour(now: Date = new Date()): string {
  const date = new Date(now.getTime());
  date.setMinutes(0, 0, 0);
  date.setHours(date.getHours() - 4);
  return toDemoDateHour(date);
}

/** Mismo clamp de `?hours=` que ga4/routes.ts (tope 168, piso 1) con un guard
 * de `NaN` para que un valor inválido no cuelgue el generador. */
export function clampDemoHours(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.min(168, Math.max(1, parsed)) : fallback;
}

/** Hash determinista y estable por string — mismo (alias, evento, fecha) →
 * mismo valor en cada refetch, nunca `Math.random`. */
function seedFromString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

// ── Monitoreo GA4 — builders (GAP-1) ─────────────────────────────────────────
// Espejos de las vistas reales de `apps/backend/src/ga4/views.ts` sobre el
// estado sembrado (DEMO_GA4_PROPERTY_HEALTH + `state.ga4Mappings`).

/** `null` si la propiedad no tiene mapeo GA4 (sin mapeo ≠ error — mismo
 * criterio que `GET .../ga4/health` y `GET .../ga4/mapping` del backend). */
export function buildDemoPropertyHealth(alias: string): Ga4PropertyHealth | null {
  const seeded = DEMO_GA4_PROPERTY_HEALTH[alias];
  const mapping = state.ga4Mappings[alias];
  if (!seeded || !mapping) return null;
  const dateHour = latestMatureDemoDateHour();
  // Mismo criterio que views.ts: disconnected O director sin fila fresca en
  // STALE_HOURS (24h).
  const collectorStale =
    mapping.state === 'disconnected' || Date.now() - new Date(mapping.lastCollectedAt).getTime() > 24 * 60 * 60 * 1000;
  return {
    propertyAlias: alias,
    linkState: mapping.state,
    dateHour,
    collectorStale,
    events: seeded.events.map((event) => {
      const variationPct =
        event.previousCount > 0 ? ((event.count - event.previousCount) / event.previousCount) * 100 : null;
      return {
        eventName: event.eventName,
        count: event.count,
        previousCount: event.previousCount,
        variationPct,
        status: event.status,
        anomalousRise: event.anomalousRise,
        severity: severityForDemoEvent(event.status, event.anomalousRise),
        outOfSetByCapacity: event.outOfSetByCapacity,
      };
    }),
  };
}

/** `GET /ga4/health` — solo propiedades conectadas CON mapeo (espejo de
 * `buildGa4Overview` + `listGa4PropertyMappingsForAliases`). */
export function buildDemoOverview(): Ga4OverviewEntry[] {
  return state.properties
    .filter((property) => state.ga4Mappings[property.alias])
    .map((property) => {
      const health = buildDemoPropertyHealth(property.alias)!;
      let criticalCount = 0;
      let attentionCount = 0;
      let growthCount = 0;
      let outOfSetCount = 0;
      for (const event of health.events) {
        if (event.outOfSetByCapacity) outOfSetCount += 1;
        if (event.severity === 'critical') criticalCount += 1;
        else if (event.severity === 'attention') attentionCount += 1;
        else if (event.severity === 'growth') growthCount += 1;
      }
      return {
        propertyAlias: property.alias,
        linkState: health.linkState,
        collectorStale: health.collectorStale,
        dateHour: health.dateHour,
        criticalCount,
        attentionCount,
        growthCount,
        outOfSetCount,
      };
    });
}

/** Serie de tendencia de UN evento — curva diurna escalada al count sembrado
 * con ruido determinista: las refetchs repintan lo mismo. Ascendente y cerrada
 * en la última hora madura, igual que `buildEventTrendSeries`. */
export function demoTrendForEvent(alias: string, eventName: string, hours: number): Ga4TrendPoint[] {
  const base = DEMO_GA4_PROPERTY_HEALTH[alias]?.events.find((event) => event.eventName === eventName)?.count ?? 0;
  const matureDate = new Date();
  matureDate.setMinutes(0, 0, 0);
  matureDate.setHours(matureDate.getHours() - 4);
  const points: Ga4TrendPoint[] = [];
  for (let index = 0; index < hours; index++) {
    const instant = new Date(matureDate.getTime() - (hours - 1 - index) * 60 * 60 * 1000);
    const hourOfDay = instant.getHours();
    const diurnal = 0.55 + 0.45 * Math.sin(((hourOfDay - 6) / 24) * Math.PI * 2);
    const noise = 0.9 + (seedFromString(`${alias}:${eventName}:${toDemoDateHour(instant)}`) % 20) / 100;
    points.push({ dateHour: toDemoDateHour(instant), count: Math.max(0, Math.round(base * diurnal * noise)) });
  }
  return points;
}

/** Métricas de negocio del rango de fechas — una fila diaria determinista por
 * día en `[startDate, endDate]`, totals sumados, mismo shape que
 * `buildPropertyMetricsSummary`. */
export function demoMetricsForRange(alias: string, startDate: string, endDate: string): Ga4PropertyMetrics {
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const cursor = new Date(startYear, startMonth - 1, startDay);
  const last = new Date(endYear, endMonth - 1, endDay);
  let totalActiveUsers = 0;
  let totalSessions = 0;
  let totalRevenue = 0;
  let totalConversions = 0;
  const dailyData: Ga4PropertyMetrics['dailyData'] = [];
  while (cursor.getTime() <= last.getTime()) {
    const date = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(
      cursor.getDate()
    ).padStart(2, '0')}`;
    const activeUsers = 240 + (seedFromString(`${alias}:${date}:users`) % 160);
    const sessions = 320 + (seedFromString(`${alias}:${date}:sessions`) % 220);
    const revenue = 1200 + (seedFromString(`${alias}:${date}:revenue`) % 4000);
    const conversions = 6 + (seedFromString(`${alias}:${date}:conversions`) % 20);
    totalActiveUsers += activeUsers;
    totalSessions += sessions;
    totalRevenue += revenue;
    totalConversions += conversions;
    dailyData.push({ date, activeUsers, sessions, totalRevenue: revenue, conversions });
    cursor.setDate(cursor.getDate() + 1);
  }
  return {
    propertyAlias: alias,
    totalActiveUsers,
    totalSessions,
    totalRevenue,
    totalConversions,
    dailyData,
  };
}

/** Segmentación por device/platform — distribución fija, orden desc por count. */
export function demoSegmentsForEvent(alias: string, eventName: string): Ga4EventSegmentation {
  const base =
    DEMO_GA4_PROPERTY_HEALTH[alias]?.events.find((event) => event.eventName === eventName)?.count ?? 0;
  const byDevice = [
    { name: 'mobile', count: Math.round(base * 0.62) },
    { name: 'desktop', count: Math.round(base * 0.31) },
    { name: 'tablet', count: Math.round(base * 0.07) },
  ].sort((a, b) => b.count - a.count);
  return {
    propertyAlias: alias,
    eventName,
    byDevice,
    byPlatform: [{ name: 'web', count: base }],
  };
}
