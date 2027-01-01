/**
 * Monitoreo a pedido: compara lo publicado en GTM con lo que llega a GA4 y con lo
 * habitual de cada evento. Lee las dos plataformas en vivo.
 */
import type { CatalogRow } from '../catalog/query.js';
import { EVENT_HEALTH_LABEL, EVENT_STATE_LABEL, type EventHealth, type EventState } from '../catalog/states.js';
import { isCorrectionOpen, resolveEventHealth } from '../catalog/validation/status.js';
import { propertyState } from '../store/state.js';
import { baselineOf, evaluateEventHealth, type EventBaseline } from './evaluator.js';
import { readDailyEventCounts, readPropertyMetrics, type Ga4Link } from './report.js';
import { addDays, BASELINE_PERIODS, daysEndingAt, lastCompleteDay } from './time.js';

/** Por debajo de este volumen, un día o un período en cero puede ser normal. */
const MIN_VOLUME = 10;
/**
 * Un conteo varía por azar cerca de la raíz de lo habitual. Una baja de menos de 2 veces eso no se avisa y una
 * de menos de 3 no se da por fallida. Con esto, de los eventos estables se dan por caídos menos del 1 %
 * (ver la simulación en `ga4.monitor.test.ts`).
 */
const NOISE = { degraded: 2, failed: 3 };
export const MONITOR_PERIODS = [7, 14, 28] as const;
export type MonitorPeriod = (typeof MONITOR_PERIODS)[number];

export interface MonitoredEvent {
  eventName: string;
  status: EventState;
  statusText: string;
  /** Junta GA4 con la última prueba en el sitio. */
  health: EventHealth;
  healthText: string;
  /** Solo lo que dice la llegada a GA4. */
  ga4Health: EventHealth;
  /** Bajó en GA4, pero después pasó la prueba en el sitio. */
  possibleFalseAlarm: boolean;
  /** Tiene una corrección abierta. */
  correcting: boolean;
  count: number;
  previousCount: number;
  variationPct: number | null;
  /** Primer día del tramo con problemas que sigue abierto. */
  since: string | null;
  lastSeen: string | null;
  anomalousRise: boolean;
  tags: Array<{ tagId: string; tagName: string; managed: boolean }>;
  note: string | null;
  /** Aviso con datos que GA4 todavía procesa: no es una caída confirmada. */
  earlySignal: string | null;
}

export interface MonitorReport {
  propertyAlias: string;
  ga4PropertyId: string;
  period: { days: number; startDate: string; endDate: string; previousStartDate: string; previousEndDate: string };
  dataUntil: string;
  processingNote: string;
  events: MonitoredEvent[];
  notInGa4: Array<{ eventName: string; tagName: string; reason: string }>;
  /** Eventos pedidos en `only` que no están en lo publicado: tampoco pueden llegar. */
  notPublished: string[];
  /** Publicados con todos sus tags en pausa: no se revisan. */
  paused: string[];
  propertyVariationPct: number | null;
  warnings: string[];
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const variation = (current: number, previous: number) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
const RANK: Record<EventHealth, number> = { no_data: 0, ok: 1, degraded: 2, failed: 3 };

/** El resultado de comparar con lo habitual, sin tomar por caída lo que cabe en el azar. */
function beyondNoise(status: EventHealth, count: number, baseline: EventBaseline | null): EventHealth {
  if (!baseline || (status !== 'failed' && status !== 'degraded')) return status;
  const drop = (baseline.median - count) / Math.sqrt(baseline.median);
  if (drop < NOISE.degraded) return 'ok';
  return drop < NOISE.failed ? 'degraded' : status;
}

/** Un día de más: así un evento que llega desde el primer día del historial cuenta como existente. */
const readingStart = (lastDay: string, days: number) =>
  addDays(lastDay, -Math.max(days * (BASELINE_PERIODS + 1), days + 21));

export function evaluateSeries(
  byDay: ReadonlyMap<string, number>,
  lastDay: string,
  periodDays: number
): { health: EventHealth } & Pick<
  MonitoredEvent,
  'count' | 'previousCount' | 'variationPct' | 'since' | 'lastSeen' | 'anomalousRise' | 'note'
> {
  const at = (day: string) => byDay.get(day) ?? 0;
  const seen = [...byDay.entries()]
    .filter(([day, count]) => count > 0 && day <= lastDay)
    .map(([day]) => day)
    .sort();
  const firstSeen = seen[0] ?? null;
  const lastSeen = seen.at(-1) ?? null;
  const periodTotal = (index: number) => sum(daysEndingAt(addDays(lastDay, -index * periodDays), periodDays).map(at));
  const count = periodTotal(0);
  const previousCount = periodTotal(1);
  const base = { count, previousCount, variationPct: variation(count, previousCount), lastSeen };
  // Lo que empezó a llegar en los días que GA4 aún procesa no es un evento que nunca llegó.
  const arrivedLater = [...byDay.entries()]
    .filter(([, total]) => total > 0)
    .map(([day]) => day)
    .sort()
    .at(-1);
  if (!firstSeen && arrivedLater) {
    return {
      ...base,
      lastSeen: arrivedLater,
      health: 'no_data',
      since: null,
      anomalousRise: false,
      note: 'Empezó a llegar hace muy poco: GA4 todavía procesa esos días.',
    };
  }
  if (!firstSeen)
    return {
      ...base,
      health: 'no_data',
      since: null,
      anomalousRise: false,
      note: 'No llegó ninguna vez en el período revisado.',
    };

  // Un período anterior a la primera aparición no es un cero real: el evento aún no existía.
  const existed = (periodStart: string) => firstSeen <= periodStart;
  const history = Array.from({ length: BASELINE_PERIODS }, (_, i) => i + 1);
  const baseline = baselineOf(
    history.filter((i) => existed(addDays(lastDay, -(i + 1) * periodDays + 1))).map(periodTotal)
  );
  const overall = evaluateEventHealth(count, baseline);

  const usualFor = (day: string) => {
    const same = baselineOf(
      history
        .map((i) => addDays(day, -7 * i))
        .filter(existed)
        .map(at)
    );
    return same && same.median >= MIN_VOLUME ? same : null;
  };
  const dayHealth = (day: string) => {
    const usual = usualFor(day);
    return usual && evaluateEventHealth(at(day), usual).status;
  };
  /** Un día suelto solo es una caída si no llegó nada: su línea base son tres valores. */
  const latestHealth = (): EventHealth => {
    const status = beyondNoise(dayHealth(lastDay) ?? 'no_data', at(lastDay), usualFor(lastDay));
    return status === 'failed' && at(lastDay) > 0 ? 'degraded' : status;
  };
  /** Sin una sola llegada nunca está «Correcto»: cayó, o llega tan poco que no se puede saber. */
  const silentHealth = (): EventHealth => {
    if (Math.max(baseline?.median ?? 0, previousCount) >= MIN_VOLUME) return 'failed';
    return Math.max(...history.map(periodTotal)) >= MIN_VOLUME ? 'degraded' : 'no_data';
  };
  const candidates: EventHealth[] = [beyondNoise(overall.status, count, baseline), latestHealth()];
  const health = count === 0 ? silentHealth() : candidates.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));

  let since: string | null = null;
  if (health === 'failed' || health === 'degraded') {
    if (at(lastDay) === 0 && lastSeen) since = addDays(lastSeen, 1);
    else {
      for (let day = lastDay; ['failed', 'degraded'].includes(dayHealth(day) ?? ''); day = addDays(day, -1))
        since = day;
    }
  }
  const note =
    count === 0 && health === 'no_data'
      ? 'No llegó en este período. Suele llegar tan poco que puede ser normal: pruébalo en el sitio para saberlo.'
      : count === 0 && health === 'degraded'
        ? 'Dejó de llegar hace varias semanas: puede ser una falla o que esa acción ya no ocurra en el sitio.'
        : health === 'no_data'
          ? 'Llega, pero todavía no hay historial suficiente para saber si es normal.'
          : null;
  return { ...base, health, since, anomalousRise: overall.anomalousRise && health === 'ok', note };
}

const HEALTH_ORDER: EventHealth[] = ['failed', 'degraded', 'no_data', 'ok'];

/** Junta lo que llega a GA4 con la última prueba en el sitio. Con varios tags manda el peor. */
function healthOf(
  rows: CatalogRow[],
  evaluated: { health: EventHealth; count: number },
  { dataUntil, timezone }: { dataUntil: string; timezone: string }
) {
  const resolved = rows.map((row) => {
    const { validations, corrections } = propertyState(row.propertyAlias);
    // La prueba y la corrección guardadas por tag son de su evento principal.
    const validation = row.secondary ? undefined : validations[row.tagId];
    return {
      ...resolveEventHealth({
        configFingerprint: row.configFingerprint,
        validation,
        ga4: { health: evaluated.health, dataUntil, timezone },
      }),
      correcting: isCorrectionOpen({
        configFingerprint: row.configFingerprint,
        validation,
        correction: row.secondary ? undefined : corrections[row.tagId],
      }),
    };
  });
  const worst = HEALTH_ORDER.find((health) => resolved.some((item) => item.health === health)) ?? 'no_data';
  const isFalseAlarm = resolved.some((item) => item.possibleFalseAlarm);
  // Llega, aunque falte historial para saber si es lo habitual. Si no llegó ninguna, pasar la prueba no lo hace correcto.
  const health =
    worst === 'no_data' && evaluated.count > 0
      ? 'ok'
      : worst === 'ok' && evaluated.count === 0 && !isFalseAlarm
        ? 'no_data'
        : worst;
  return {
    health,
    healthText: EVENT_HEALTH_LABEL[health],
    ga4Health: evaluated.health,
    possibleFalseAlarm: health === 'ok' && isFalseAlarm,
    correcting: resolved.some((item) => item.correcting),
  };
}

const GROUPED = 'GA4 agrupó eventos en «(other)»: alguno puede figurar como ausente y sí estar llegando.';
const THRESHOLDED =
  'GA4 ocultó datos de pocos usuarios para proteger su privacidad: un evento con pocas llegadas puede figurar en cero.';

/** Por qué una ausencia o una caída pueden no ser reales: GA4 no entregó todas las filas. */
export const missingRowsNotes = ({ warnings }: Pick<MonitorReport, 'warnings'>): string[] =>
  warnings.filter((warning) => warning === GROUPED || warning === THRESHOLDED);

export async function monitorProperty(
  link: Ga4Link,
  catalog: readonly CatalogRow[],
  options: { days?: MonitorPeriod; now?: Date; only?: readonly string[] } = {}
): Promise<MonitorReport> {
  const days = options.days ?? 7;
  const lastDay = lastCompleteDay(options.now ?? new Date(), link.timezone);
  const yesterday = addDays(lastDay, 1);
  // La línea base por día de la semana necesita tres semanas antes del período.
  const start = readingStart(lastDay, days);
  const { counts, sampled, grouped, thresholded } = await readDailyEventCounts(link, start, yesterday);

  const totals = new Map<string, number>();
  for (const byDay of counts.values())
    for (const [day, count] of byDay) totals.set(day, (totals.get(day) ?? 0) + count);
  const range = (last: string) => sum(daysEndingAt(last, days).map((day) => totals.get(day) ?? 0));
  const propertyVariationPct = variation(range(lastDay), range(addDays(lastDay, -days)));
  const yesterdayArrived = (totals.get(yesterday) ?? 0) >= 0.5 * (totals.get(addDays(yesterday, -7)) ?? Infinity);

  const active = catalog.filter((row) => row.isLive);
  const only = options.only && new Set(options.only);
  const included = (eventName: string) => !only || only.has(eventName);
  const byEvent = new Map<string, CatalogRow[]>();
  const notInGa4: MonitorReport['notInGa4'] = [];
  for (const row of active) {
    if (row.expectedInGa4) byEvent.set(row.eventName, [...(byEvent.get(row.eventName) ?? []), row]);
    else if (included(row.eventName))
      notInGa4.push({
        eventName: row.eventName,
        tagName: row.tagName,
        reason:
          row.tagType === 'gaawe'
            ? 'El nombre del evento sale de una variable: no se sabe cuál buscar en GA4.'
            : 'Va a otra plataforma: GA4 no puede confirmar si llega.',
      });
  }

  const events: MonitoredEvent[] = [...byEvent]
    .filter(([eventName]) => included(eventName))
    .map(([eventName, rows]) => {
      const byDay = counts.get(eventName) ?? new Map<string, number>();
      const evaluated = evaluateSeries(byDay, lastDay, days);
      const usual = byDay.get(addDays(yesterday, -7)) ?? 0;
      const silentYesterday =
        yesterdayArrived && usual >= MIN_VOLUME && (byDay.get(yesterday) ?? 0) === 0 && evaluated.health !== 'failed';
      return {
        eventName,
        status: rows[0]!.status,
        statusText: EVENT_STATE_LABEL[rows[0]!.status],
        ...evaluated,
        ...healthOf(rows, evaluated, { dataUntil: lastDay, timezone: link.timezone }),
        tags: rows.map((row) => ({ tagId: row.tagId, tagName: row.tagName, managed: row.managed })),
        earlySignal: silentYesterday
          ? 'Ayer no llegó, aunque otros eventos sí. GA4 aún procesa ese día: conviene revisarlo mañana o probarlo ahora.'
          : null,
      };
    });
  const urgency = (event: MonitoredEvent) =>
    event.health === 'no_data' && event.count === 0 ? 2.5 : RANK[event.health] + (event.earlySignal ? 0.5 : 0);
  events.sort((a, b) => urgency(b) - urgency(a) || b.count - a.count);

  const paused = [...new Set(catalog.filter((row) => row.paused).map((row) => row.eventName))].filter(
    (name) => included(name) && !active.some((row) => row.eventName === name)
  );

  const warnings: string[] = [];
  if (sampled) warnings.push('GA4 estimó una parte de los datos con una muestra: los conteos son aproximados.');
  if (grouped) warnings.push(GROUPED);
  if (thresholded) warnings.push(THRESHOLDED);
  if (counts.size === 0)
    warnings.push(
      'GA4 no tiene ningún evento en el período. Revisa que sea la propiedad correcta y que el tag base esté activo.'
    );
  else if (
    byEvent.size > 0 &&
    ![...byEvent.keys()].some((name) => [...(counts.get(name)?.values() ?? [])].some((count) => count > 0))
  ) {
    // Se mira todo lo publicado: que falte un solo evento vigilado no dice nada de la propiedad.
    warnings.push(
      'GA4 recibe datos, pero ninguno de los eventos publicados. Puede que esta no sea la propiedad de GA4 de este contenedor: compruébalo antes de buscar fallas.'
    );
  } else if (propertyVariationPct !== null && propertyVariationPct <= -50) {
    warnings.push(
      'Bajó el conjunto de eventos de la propiedad, no solo uno. Revisa primero el tráfico, el consentimiento y el tag base.'
    );
  }
  return {
    propertyAlias: link.propertyAlias,
    ga4PropertyId: link.ga4PropertyId,
    period: {
      days,
      startDate: addDays(lastDay, -days + 1),
      endDate: lastDay,
      previousStartDate: addDays(lastDay, -2 * days + 1),
      previousEndDate: addDays(lastDay, -days),
    },
    dataUntil: lastDay,
    processingNote: `Se compara hasta el ${lastDay}. GA4 puede tardar hasta 48 horas en terminar un día, por eso ayer y hoy no cuentan como caída.`,
    events,
    notInGa4,
    notPublished: [...(only ?? [])].filter(
      (name) => !paused.includes(name) && !active.some((row) => row.eventName === name)
    ),
    paused,
    propertyVariationPct,
    warnings,
  };
}

/** Usuarios activos, sesiones, ingresos y eventos clave del período y del anterior. */
export async function propertyTotals({ period }: MonitorReport, link: Ga4Link) {
  const [current, previous] = await Promise.all([
    readPropertyMetrics(link, period.startDate, period.endDate),
    readPropertyMetrics(link, period.previousStartDate, period.previousEndDate),
  ]);
  return { current, previous };
}

export async function eventTrend(link: Ga4Link, eventName: string, options: { days?: MonitorPeriod; now?: Date } = {}) {
  const days = options.days ?? 7;
  const lastDay = lastCompleteDay(options.now ?? new Date(), link.timezone);
  const start = readingStart(lastDay, days);
  const { counts, sampled, grouped, thresholded } = await readDailyEventCounts(link, start, addDays(lastDay, 1));
  const byDay = counts.get(eventName) ?? new Map<string, number>();
  return {
    eventName,
    ...evaluateSeries(byDay, lastDay, days),
    dataUntil: lastDay,
    daily: daysEndingAt(lastDay, days * 2).map((day) => ({ day, count: byDay.get(day) ?? 0 })),
    sampled,
    grouped,
    thresholded,
  };
}
