/**
 * Recolección horaria de métricas GA4 — Fase 2 (sección 5, D1-D8, D12;
 * testeable sin Inngest, mismo split que
 * `qa/run-qa-cycle.ts` vs. `qa/inngest-functions.ts`).
 *
 * Un `runReport` por propiedad por corrida (`dimensions: ['dateHour',
 * 'eventName']`, D1), envuelto en `p-retry` (backoff+jitter en 429/5xx) y con
 * concurrencia acotada entre propiedades (`p-limit`, respeta la cuota
 * concurrente 10/50 de la API). Idempotente: upsert por
 * `(property_alias, hora_local, event_name)`.
 *
 * **Set de eventos a monitorear (G3/D6)** — decisión de diseño de esta
 * implementación, documentada porque el plan deja el detalle fino a
 * criterio de la fase: el universo candidato es
 * `published_events_catalog` (activos de ESTE alias) ∪ `knowledge_events`
 * (vocabulario de la organización). De ahí se QUERYAN contra GA4 los que
 * cumplan cualquiera de:
 *   1. top-`TOP_N_EVENTS` por volumen acumulado localmente en los últimos 7
 *      días maduros (`ga4_metrics_hourly`) — el caso de régimen estable.
 *   2. sin ninguna fila local todavía (arranque en frío) — así un evento
 *      recién agregado al catálogo/vocabulario entra desde la primera
 *      corrida sin esperar al census semanal ni acumular volumen antes.
 *   3. publicado dentro de `RECENT_PUBLISH_WINDOW_DAYS` días — igual que (2)
 *      pero por fecha de publicación en vez de ausencia de historial.
 * El resto de los candidatos NO se consulta esta corrida (costo/cardinalidad,
 * D6) — quedan fuera del `runReport`, y es responsabilidad de
 * `evaluator.ts` mostrarlos como `sin_datos` con la marca "fuera de set por
 * capacidad", nunca `caido`.
 *
 * **Census semanal (G3/D6/D12)**: aparte del ranking por acumulación local
 * de arriba, una vez por semana por propiedad se corre un `runReport` de
 * `eventName`+`eventCount` sobre 7 días (sin `dateHour`) — sirve para (a) el
 * costo/cuota quede reflejado igual que cualquier otra llamada (D2) y (b)
 * revalidar el cross-check GTM↔GA4 (D12, `revalidateGa4PropertyMapping`) sin
 * sumar un cron aparte. El re-ranqueo fino contra el census en sí no hace
 * falta con la regla (2) de arriba ya cubriendo el arranque en frío en cada
 * corrida horaria — simplificación deliberada de esta iteración, documentada
 * acá para que quede explícita y no oculta.
 */
import { childLogger } from '../lib/logger.js';
import pRetry from 'p-retry';
import pLimit from 'p-limit';
import { getGa4Client } from './client.js';
import {
  listActiveGa4PropertyMappings,
  revalidateGa4PropertyMapping,
  updateGa4CollectorState,
  type Ga4PropertyMapping,
  type Ga4PropertyQuotaSnapshot,
} from './property-mapping.js';
import { STALE_HOURS, STALE_FAILED_RUNS, collectionDateRange, censusDateRange } from './time.js';
import { computeMonitoredEventSet } from './collector-event-set.js';
import { RETRY_OPTIONS, extractPropertyQuota } from './collector-report.js';
import { fetchHourlyRows, upsertHourlyRows } from './collector-hourly.js';
import { fetchDailyMetrics, upsertDailyMetricsRows, fetchEventSegmentation, upsertSegmentationRows } from './collector-segmentation.js';
export { type Ga4DailyMetricsRow, type Ga4SegmentationRow, fetchDailyMetrics, fetchEventSegmentation } from './collector-segmentation.js';
export { type Ga4HourlyRow } from './collector-hourly.js';
export { REPORT_PAGE_SIZE } from './collector-report.js';
export { TOP_N_EVENTS, RECENT_PUBLISH_WINDOW_DAYS, type MonitoredEventSet, computeMonitoredEventSet } from './collector-event-set.js';

const log = childLogger('ga4.collector');

export const CENSUS_INTERVAL_DAYS = 7;
export const COLLECTOR_CONCURRENCY = 3;
/** Margen de tokens/día que se deja sin usar antes de saltar una propiedad en el pre-check de cuota (D8) — nunca se corre pegado al límite exacto. */
const QUOTA_SAFETY_MARGIN = 500;

const QUOTA_SAFETY_MARGIN_EXTENDED = QUOTA_SAFETY_MARGIN + 2000;

/** La cuota diaria de GA4 se renueva a medianoche del Pacífico. */
function pacificDay(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/**
 * D8: lee la `PropertyQuota` logueada de la corrida previa — `true` si hay
 * presupuesto para correr esta vez, sin pedir ningún request nuevo solo para
 * chequear. La foto se guarda junto con `lastCollectedAt`: si es de un día de
 * cuota anterior ya no vale. Sin esto, una propiedad que quedó cerca del límite
 * se salteaba para siempre (al saltearla nunca se volvía a leer su cuota).
 */
export function hasQuotaBudget(
  lastQuota: Ga4PropertyQuotaSnapshot | null,
  observedAt: Date | null = null,
  now: Date = new Date()
): boolean {
  if (observedAt && pacificDay(observedAt) !== pacificDay(now)) return true;
  const remaining = lastQuota?.tokensPerDay?.remaining;
  if (typeof remaining !== 'number') return true; // sin dato previo (primera corrida) — nunca bloquea por falta de historial
  return remaining > QUOTA_SAFETY_MARGIN;
}

// ── Fase 6: helper para decidir si correr Calls 2 y 3 ──────────────────────

/** Fase 6: ¿hay cuota suficiente para los calls opcionales de segmentación? (pre-check con margen extendido). */
export function hasExtendedQuotaBudget(lastQuota: Ga4PropertyQuotaSnapshot | null | undefined): boolean {
  if (!lastQuota) return true;
  const remaining = lastQuota.tokensPerDay?.remaining;
  if (typeof remaining !== 'number') return true;
  return remaining > QUOTA_SAFETY_MARGIN_EXTENDED;
}

/**
 * Recolección de UNA propiedad — backfill de `BACKFILL_DAYS` si nunca
 * recolectó nada (D7, `lastCollectedAt === null`); si no, desde la última
 * corrida exitosa (ver `collectionDateRange`). Lanza si `runReport` termina de
 * fallar tras los reintentos — el caller (`runGa4CollectionCycle`) es quien
 * decide qué hacer con una propiedad que falla.
 */
export async function collectPropertyMetrics(mapping: Ga4PropertyMapping, now: Date = new Date()): Promise<void> {
  const { queried } = await computeMonitoredEventSet(mapping, now);
  if (queried.length === 0) {
    log.info({ alias: mapping.propertyAlias }, 'sin eventos para monitorear esta corrida (catálogo/Knowledge vacíos)');
    return;
  }

  const isFirstRun = mapping.lastCollectedAt === null;
  const dateRange = collectionDateRange(now, mapping.timezone, mapping.lastCollectedAt);

  // Call 1 (existente): event counts por hora — Fase A, siempre corre
  const { rows, propertyQuota } = await fetchHourlyRows(mapping, dateRange, queried, now);
  await upsertHourlyRows(mapping.propertyAlias, rows);
  await updateGa4CollectorState(mapping.propertyAlias, {
    lastCollectedAt: now,
    ...(propertyQuota ? { lastPropertyQuota: propertyQuota } : {}),
  });
  log.info(
    { alias: mapping.propertyAlias, rows: rows.length, isFirstRun, eventCount: queried.length },
    isFirstRun ? 'backfill inicial de GA4 completado' : 'recolección horaria de GA4 completada'
  );

  // Calls 2 y 3 (Fase 6): opcionales, no bloquean si fallan ni si no hay cuota
  if (hasExtendedQuotaBudget(mapping.lastPropertyQuota)) {
    try {
      const { rows: dailyRows } = await fetchDailyMetrics(mapping, dateRange, now);
      await upsertDailyMetricsRows(mapping.propertyAlias, dailyRows);
      log.info({ alias: mapping.propertyAlias, rows: dailyRows.length }, 'Call 2 — métricas diarias completadas');
    } catch (error) {
      log.warn({ alias: mapping.propertyAlias, err: error }, 'Call 2 — métricas diarias falló, se omite esta corrida');
    }

    try {
      const { rows: segRows } = await fetchEventSegmentation(mapping, dateRange, queried, now);
      await upsertSegmentationRows(mapping.propertyAlias, segRows);
      log.info({ alias: mapping.propertyAlias, rows: segRows.length }, 'Call 3 — segmentación completada');
    } catch (error) {
      log.warn({ alias: mapping.propertyAlias, err: error }, 'Call 3 — segmentación falló, se omite esta corrida');
    }
  } else {
    log.warn({ alias: mapping.propertyAlias }, 'cuota insuficiente para Calls 2 y 3 (Fase 6) — se omiten');
  }
}

/** Census semanal (G3/D12) — solo corre si pasaron >= `CENSUS_INTERVAL_DAYS` desde la última vez (o nunca corrió). Ver el comentario del módulo para qué cubre y qué simplificación deliberada asume. */
export async function runWeeklyCensusAndRevalidate(mapping: Ga4PropertyMapping, now: Date = new Date()): Promise<void> {
  if (mapping.lastCensusAt && now.getTime() - mapping.lastCensusAt.getTime() < CENSUS_INTERVAL_DAYS * 24 * 3600_000) {
    return;
  }
  const { candidates } = await computeMonitoredEventSet(mapping, now);
  const client = getGa4Client();
  let propertyQuota: Ga4PropertyQuotaSnapshot | undefined;
  if (candidates.length > 0) {
    const { propertyQuota: quota } = await pRetry(
      () =>
        client.runReport({
          propertyId: mapping.ga4PropertyId,
          dateRanges: [censusDateRange(now, mapping.timezone)],
          dimensions: ['eventName'],
          metrics: ['eventCount'],
          keepEmptyRows: true,
        }),
      RETRY_OPTIONS
    );
    propertyQuota = extractPropertyQuota(quota);
  }

  // D12: revalidación periódica del cross-check GTM↔GA4, junto al census
  // (nunca en cada corrida horaria) — reusa la función de Fase 1, nunca
  // duplica la lógica de leer el tag GTM.
  await revalidateGa4PropertyMapping(mapping.propertyAlias);

  await updateGa4CollectorState(mapping.propertyAlias, {
    lastCensusAt: now,
    ...(propertyQuota ? { lastPropertyQuota: propertyQuota } : {}),
  });
  log.info({ alias: mapping.propertyAlias }, 'census semanal + revalidación de cross-check completados');
}

export interface Ga4CollectionCycleResult {
  collected: string[];
  skippedByQuota: string[];
  markedDisconnected: string[];
  failed: { alias: string; error: string }[];
}

/**
 * Orquesta la recolección de TODAS las propiedades mapeadas (`state !=
 * 'disconnected'`) — llamado por el cron de `inngest-functions.ts`, pero
 * testeable sin Inngest. Concurrencia acotada (`p-limit`, respeta la cuota
 * concurrente 10/50 de la API). Detector de *stale* (D5): pasa a
 * `disconnected` solo una propiedad que acumula `STALE_FAILED_RUNS` corridas
 * fallidas seguidas y además lleva > `STALE_HOURS` sin una exitosa. El tiempo
 * con la app cerrada no suma fallos.
 */
export async function runGa4CollectionCycle(now: Date = new Date()): Promise<Ga4CollectionCycleResult> {
  const mappings = await listActiveGa4PropertyMappings();
  const limit = pLimit(COLLECTOR_CONCURRENCY);
  const result: Ga4CollectionCycleResult = { collected: [], skippedByQuota: [], markedDisconnected: [], failed: [] };

  await Promise.all(
    mappings.map((mapping) =>
      limit(async () => {
        if (!hasQuotaBudget(mapping.lastPropertyQuota, mapping.lastCollectedAt, now)) {
          result.skippedByQuota.push(mapping.propertyAlias);
          log.warn({ alias: mapping.propertyAlias }, 'cuota diaria de GA4 agotada — se posterga esta propiedad');
          return;
        }
        try {
          await collectPropertyMetrics(mapping, now);
          // El censo es aparte: si falla, los datos ya guardados siguen valiendo
          // y la propiedad no debe quedar sin líneas base ni alertas.
          await runWeeklyCensusAndRevalidate(mapping, now).catch((error: unknown) => {
            log.warn({ alias: mapping.propertyAlias, err: error }, 'falló el censo semanal de GA4; se reintenta en la próxima corrida');
          });
          await updateGa4CollectorState(mapping.propertyAlias, { consecutiveFailures: 0 });
          result.collected.push(mapping.propertyAlias);
        } catch (error) {
          const consecutiveFailures = mapping.consecutiveFailures + 1;
          await updateGa4CollectorState(mapping.propertyAlias, { consecutiveFailures });
          const staleSince = mapping.lastCollectedAt ? now.getTime() - mapping.lastCollectedAt.getTime() : Infinity;
          if (consecutiveFailures >= STALE_FAILED_RUNS && staleSince > STALE_HOURS * 3600_000) {
            await updateGa4CollectorState(mapping.propertyAlias, { state: 'disconnected' });
            result.markedDisconnected.push(mapping.propertyAlias);
            log.error({ alias: mapping.propertyAlias, err: error }, 'propiedad marcada disconnected por falla sostenida del collector');
          } else {
            log.warn({ alias: mapping.propertyAlias, err: error }, 'falla transitoria del collector — no es stale todavía');
          }
          result.failed.push({ alias: mapping.propertyAlias, error: error instanceof Error ? error.message : String(error) });
        }
      })
    )
  );

  return result;
}
