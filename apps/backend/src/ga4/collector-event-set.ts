/**
 * Set de eventos a monitorear por corrida (G3/D6): candidatos del catálogo y de Knowledge, y cuáles se consultan a GA4.
 */
import { and, eq, gte, desc, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ga4MetricsHourly, publishedEventsCatalog, knowledgeEvents } from '../db/schema.js';
import { type Ga4PropertyMapping } from './property-mapping.js';
import { formatDateHour } from './time.js';

export const TOP_N_EVENTS = 30;

export const RECENT_PUBLISH_WINDOW_DAYS = 7;

/** Universo candidato de eventos a monitorear (G3): publicados activos de este alias ∪ vocabulario de Knowledge de la organización. */
async function candidateEvents(
  alias: string,
  organizationId: string
): Promise<{ name: string; publishedAt: Date | null }[]> {
  const [published, knowledge] = await Promise.all([
    db
      .select({ eventName: publishedEventsCatalog.eventName, publishedAt: publishedEventsCatalog.publishedAt })
      .from(publishedEventsCatalog)
      .where(and(eq(publishedEventsCatalog.propertyAlias, alias), eq(publishedEventsCatalog.status, 'active'))),
    db.select({ name: knowledgeEvents.name }).from(knowledgeEvents).where(eq(knowledgeEvents.organizationId, organizationId)),
  ]);
  const byName = new Map<string, Date | null>();
  for (const row of published) {
    const previous = byName.get(row.eventName);
    if (previous === undefined || (row.publishedAt && (!previous || row.publishedAt > previous))) {
      byName.set(row.eventName, row.publishedAt);
    }
  }
  for (const row of knowledge) {
    if (!byName.has(row.name)) byName.set(row.name, null);
  }
  return [...byName.entries()].map(([name, publishedAt]) => ({ name, publishedAt }));
}

/** Top-N por volumen acumulado en `ga4_metrics_hourly` desde `sinceDateHour` (inclusive) — régimen estable de G3/D6. */
async function topEventsByLocalVolume(alias: string, sinceDateHour: string, limit: number): Promise<Set<string>> {
  const rows = await db
    .select({ eventName: ga4MetricsHourly.eventName, total: sql<number>`sum(${ga4MetricsHourly.count})`.as('total') })
    .from(ga4MetricsHourly)
    .where(and(eq(ga4MetricsHourly.propertyAlias, alias), gte(ga4MetricsHourly.horaLocal, sinceDateHour)))
    .groupBy(ga4MetricsHourly.eventName)
    .orderBy(desc(sql`total`))
    .limit(limit);
  return new Set(rows.map((row) => row.eventName));
}

/** Nombres de `candidates` sin NINGUNA fila en `ga4_metrics_hourly` para este alias todavía — arranque en frío (ver comentario del módulo). */
async function neverCollectedLocally(alias: string, candidates: string[]): Promise<Set<string>> {
  if (candidates.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ eventName: ga4MetricsHourly.eventName })
    .from(ga4MetricsHourly)
    .where(eq(ga4MetricsHourly.propertyAlias, alias));
  const seen = new Set(rows.map((row) => row.eventName));
  return new Set(candidates.filter((name) => !seen.has(name)));
}

export interface MonitoredEventSet {
  /** Universo completo (catálogo ∪ Knowledge) — lo que el evaluador necesita para poder marcar `sin_datos`/"fuera de set" a lo no consultado. */
  candidates: string[];
  /** Subconjunto que efectivamente se pide a GA4 esta corrida. */
  queried: string[];
}

/** Arma el set de eventos a monitorear de una propiedad (G3/D6) — ver el comentario del módulo para la regla completa. */
export async function computeMonitoredEventSet(mapping: Ga4PropertyMapping, now: Date): Promise<MonitoredEventSet> {
  const candidateRows = await candidateEvents(mapping.propertyAlias, mapping.organizationId);
  const candidates = candidateRows.map((row) => row.name);
  if (candidates.length === 0) return { candidates: [], queried: [] };

  const sevenDaysAgo = formatDateHour(new Date(now.getTime() - 7 * 24 * 3600_000), mapping.timezone);
  const [top, coldStart] = await Promise.all([
    topEventsByLocalVolume(mapping.propertyAlias, sevenDaysAgo, TOP_N_EVENTS),
    neverCollectedLocally(mapping.propertyAlias, candidates),
  ]);
  const recentCutoff = now.getTime() - RECENT_PUBLISH_WINDOW_DAYS * 24 * 3600_000;
  const recentlyPublished = new Set(
    candidateRows.filter((row) => row.publishedAt && row.publishedAt.getTime() >= recentCutoff).map((row) => row.name)
  );

  const queried = candidates.filter((name) => top.has(name) || coldStart.has(name) || recentlyPublished.has(name));
  return { candidates, queried };
}
