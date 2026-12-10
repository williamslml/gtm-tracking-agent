/**
 * Herramientas de solo lectura del chat de Monitoreo y el resumen de salud que recibe.
 */
import { z } from 'zod';
import { subDays } from 'date-fns';
import { type ToolSet } from 'ai';
import { childLogger } from '../lib/logger.js';
import { type PropertyRole } from '../access/property-access.js';
import { buildEventCountSummary, buildEventSegmentation, buildEventTrendSeries, buildGa4Overview, buildPropertyHealthView, buildPropertyMetricsSummary } from '../ga4/views.js';
import { listGa4PropertyMappingsForAliases, type Ga4PropertyMapping } from '../ga4/property-mapping.js';
import { formatDateRangeDay } from '../ga4/time.js';

const monitoringLog = childLogger('chat-monitoring');

/**
 * Tools de monitoreo — Fase 5 (sección 5.4).
 * Definidas inline en chat.ts, NO en el servidor MCP (decisión G4).
 * Solo se registran cuando `context === 'monitoring'`.
 *
 * `monitoring_insight`: el modelo la llama para generar visualizaciones
 * (gráficos de tendencia, resúmenes de propiedad, comparaciones, etc.).
 *
 * `monitoring_query`: el modelo la llama para obtener datos específicos
 * sin generar gráfico (event counts, listas de eventos, estado de salud).
 */
type MonitoringDateRange = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days';

export interface MonitoringToolDeps {
  listMappings: typeof listGa4PropertyMappingsForAliases;
  buildOverview: typeof buildGa4Overview;
  buildHealth: typeof buildPropertyHealthView;
  buildTrend: typeof buildEventTrendSeries;
  buildEventCount: typeof buildEventCountSummary;
  buildMetrics: typeof buildPropertyMetricsSummary;
  buildSegmentation: typeof buildEventSegmentation;
}

const defaultMonitoringToolDeps: MonitoringToolDeps = {
  listMappings: listGa4PropertyMappingsForAliases,
  buildOverview: buildGa4Overview,
  buildHealth: buildPropertyHealthView,
  buildTrend: buildEventTrendSeries,
  buildEventCount: buildEventCountSummary,
  buildMetrics: buildPropertyMetricsSummary,
  buildSegmentation: buildEventSegmentation,
};

type MonitoringToolError = { error: string };

function monitoringError(message: string): MonitoringToolError {
  return { error: message };
}

function dateRangeForMapping(
  mapping: Ga4PropertyMapping,
  range: MonitoringDateRange,
  offsetDays = 0
): { startDate: string; endDate: string } {
  const spanDays = range === 'last_7_days' ? 6 : range === 'last_30_days' ? 29 : 0;
  const extraDays = range === 'yesterday' ? 1 : 0;
  const end = subDays(new Date(), offsetDays + extraDays);
  const start = subDays(end, spanDays);
  return {
    startDate: formatDateRangeDay(start, mapping.timezone),
    endDate: formatDateRangeDay(end, mapping.timezone),
  };
}

function hoursForRange(range: MonitoringDateRange): number {
  if (range === 'last_30_days') return 168;
  if (range === 'last_7_days') return 168;
  if (range === 'yesterday') return 48;
  return 24;
}

/**
 * Construye las tools read-only del chat de monitoreo con el conjunto de
 * propiedades ya autorizado por la sesión y el selector del dashboard.
 * Todas las consultas pasan por las vistas GA4 compartidas con la UI.
 */
export function buildMonitoringTools(
  accessible: Array<{ propertyAlias: string; role: PropertyRole }>,
  activePropertyAliases: string[] | undefined,
  deps: MonitoringToolDeps = defaultMonitoringToolDeps
): ToolSet {
  const allowedAliases = new Set(
    accessible
      .filter((property) => activePropertyAliases?.includes(property.propertyAlias))
      .map((property) => property.propertyAlias)
  );

  const validateAlias = (propertyAlias?: string): string | undefined => {
    if (propertyAlias && !allowedAliases.has(propertyAlias)) {
      return `No tienes acceso de monitoreo a la propiedad "${propertyAlias}".`;
    }
    return undefined;
  };

  const loadMappings = async (propertyAlias?: string): Promise<Ga4PropertyMapping[] | MonitoringToolError> => {
    const invalidAlias = validateAlias(propertyAlias);
    if (invalidAlias) return monitoringError(invalidAlias);
    const aliases = propertyAlias ? [propertyAlias] : [...allowedAliases];
    const mappings = await deps.listMappings(aliases);
    return mappings.filter((mapping) => allowedAliases.has(mapping.propertyAlias));
  };

  const loadSingleMapping = async (
    propertyAlias?: string
  ): Promise<Ga4PropertyMapping | MonitoringToolError> => {
    const invalidAlias = validateAlias(propertyAlias);
    if (invalidAlias) return monitoringError(invalidAlias);
    const aliases = propertyAlias ? [propertyAlias] : [...allowedAliases];
    if (aliases.length !== 1) {
      return monitoringError('Indica la propiedad que quieres consultar.');
    }
    const mappings = await deps.listMappings(aliases);
    const mapping = mappings.find((candidate) => candidate.propertyAlias === aliases[0]);
    return mapping ?? monitoringError(`"${aliases[0]}" todavía no tiene una propiedad de GA4 conectada.`);
  };

  const monitoringInsightTool = {
    description:
      'Generar un insight de monitoreo con datos reales de GA4: tendencia, salud, comparación, diagnóstico, métricas o segmentación.',
    inputSchema: z.object({
      insightType: z.enum([
        'event_trend',
        'property_summary',
        'comparison',
        'health_overview',
        'priority_list',
        'diagnostic',
        'metric_summary',
        'segmentation',
      ]),
      propertyAlias: z.string().optional().describe('Alias de la propiedad'),
      eventName: z.string().optional().describe('Nombre del evento'),
      hours: z.number().int().min(1).max(168).optional().default(48),
      compareWith: z.enum(['yesterday', 'last_week', 'last_month']).optional(),
      dateRange: z.enum(['today', 'yesterday', 'last_7_days', 'last_30_days']).optional().default('last_7_days'),
    }),
    execute: async (params: {
      insightType: string;
      propertyAlias?: string;
      eventName?: string;
      hours?: number;
      compareWith?: string;
      dateRange?: MonitoringDateRange;
    }) => {
      const mappings = await loadMappings(params.propertyAlias);
      if ('error' in mappings) return mappings;
      if (mappings.length === 0) return monitoringError('Ninguna de las propiedades elegidas tiene una propiedad de GA4 conectada.');

      switch (params.insightType) {
        case 'health_overview':
          return { insightType: params.insightType, properties: await deps.buildOverview(mappings) };
        case 'property_summary':
        case 'diagnostic': {
          const health = await Promise.all(mappings.map((mapping) => deps.buildHealth(mapping)));
          return {
            insightType: params.insightType,
            properties: health.map((view) => ({
              ...view,
              events: params.eventName ? view.events.filter((event) => event.eventName === params.eventName) : view.events,
            })),
          };
        }
        case 'priority_list': {
          const health = await Promise.all(mappings.map((mapping) => deps.buildHealth(mapping)));
          return {
            insightType: params.insightType,
            items: health.flatMap((view) =>
              view.events
                .filter((event) => event.severity === 'critical' || event.severity === 'attention' || event.severity === 'growth')
                .map((event) => ({ propertyAlias: view.propertyAlias, ...event }))
            ),
          };
        }
        case 'event_trend': {
          if (!params.eventName) return monitoringError('Indica el nombre del evento para construir la tendencia.');
          const mapping = await loadSingleMapping(params.propertyAlias);
          if ('error' in mapping) return mapping;
          return {
            insightType: params.insightType,
            propertyAlias: mapping.propertyAlias,
            eventName: params.eventName,
            series: await deps.buildTrend(mapping, params.eventName, new Date(), Math.min(Math.max(params.hours ?? 48, 1), 168)),
          };
        }
        case 'metric_summary': {
          const range = params.dateRange ?? 'last_7_days';
          return {
            insightType: params.insightType,
            range,
            properties: await Promise.all(
              mappings.map((mapping) => {
                const dates = dateRangeForMapping(mapping, range);
                return deps.buildMetrics(mapping, dates.startDate, dates.endDate);
              })
            ),
          };
        }
        case 'comparison': {
          const range = params.compareWith === 'yesterday' ? 'yesterday' : 'last_7_days';
          const offsetDays = params.compareWith === 'last_month' ? 30 : params.compareWith === 'last_week' ? 7 : 1;
          return {
            insightType: params.insightType,
            compareWith: params.compareWith ?? 'yesterday',
            properties: await Promise.all(
              mappings.map(async (mapping) => {
                const current = dateRangeForMapping(mapping, range);
                const previous = dateRangeForMapping(mapping, range, offsetDays);
                return {
                  propertyAlias: mapping.propertyAlias,
                  current: await deps.buildMetrics(mapping, current.startDate, current.endDate),
                  previous: await deps.buildMetrics(mapping, previous.startDate, previous.endDate),
                };
              })
            ),
          };
        }
        case 'segmentation': {
          if (!params.eventName) return monitoringError('Indica el nombre del evento para segmentarlo.');
          const mapping = await loadSingleMapping(params.propertyAlias);
          if ('error' in mapping) return mapping;
          return {
            insightType: params.insightType,
            data: await deps.buildSegmentation(mapping, params.eventName, Math.min(Math.max(params.hours ?? 48, 1), 168)),
          };
        }
        default:
          return monitoringError(`Tipo de insight no soportado: ${params.insightType}`);
      }
    },
  };

  const monitoringQueryTool = {
    description:
      'Consultar datos específicos de monitoreo sin generar gráfico: eventos, salud, métricas o segmentación.',
    inputSchema: z.object({
      queryType: z.enum(['event_count', 'event_list', 'property_list', 'health_status', 'metric_count', 'segment_data']),
      propertyAlias: z.string().optional().describe('Alias de la propiedad'),
      eventName: z.string().optional().describe('Nombre del evento'),
      dateRange: z.enum(['today', 'yesterday', 'last_7_days', 'last_30_days']).optional().default('today'),
    }),
    execute: async (params: { queryType: string; propertyAlias?: string; eventName?: string; dateRange?: MonitoringDateRange }) => {
      const mappings = await loadMappings(params.propertyAlias);
      if ('error' in mappings) return mappings;
      if (mappings.length === 0) {
        const needsSingleProperty = new Set(['event_count', 'metric_count', 'segment_data']).has(params.queryType);
        return monitoringError(
          needsSingleProperty && !params.propertyAlias && allowedAliases.size > 1
            ? 'Indica la propiedad que quieres consultar.'
            : 'Ninguna de las propiedades elegidas tiene una propiedad de GA4 conectada.'
        );
      }

      switch (params.queryType) {
        case 'property_list':
          return { queryType: params.queryType, properties: mappings.map((mapping) => mapping.propertyAlias) };
        case 'health_status':
          return { queryType: params.queryType, properties: await deps.buildOverview(mappings) };
        case 'event_list':
          return {
            queryType: params.queryType,
            properties: await Promise.all(
              mappings.map(async (mapping) => ({ propertyAlias: mapping.propertyAlias, events: (await deps.buildHealth(mapping)).events }))
            ),
          };
        case 'event_count': {
          if (!params.eventName) return monitoringError('Indica el nombre del evento para consultar su conteo.');
          const mapping = await loadSingleMapping(params.propertyAlias);
          if ('error' in mapping) return mapping;
          const dates = dateRangeForMapping(mapping, params.dateRange ?? 'today');
          return {
            queryType: params.queryType,
            data: await deps.buildEventCount(mapping, params.eventName, dates.startDate, dates.endDate),
          };
        }
        case 'metric_count': {
          const mapping = await loadSingleMapping(params.propertyAlias);
          if ('error' in mapping) return mapping;
          const dates = dateRangeForMapping(mapping, params.dateRange ?? 'today');
          return {
            queryType: params.queryType,
            data: await deps.buildMetrics(mapping, dates.startDate, dates.endDate),
          };
        }
        case 'segment_data': {
          if (!params.eventName) return monitoringError('Indica el nombre del evento para consultar su segmentación.');
          const mapping = await loadSingleMapping(params.propertyAlias);
          if ('error' in mapping) return mapping;
          return {
            queryType: params.queryType,
            data: await deps.buildSegmentation(mapping, params.eventName, hoursForRange(params.dateRange ?? 'today')),
          };
        }
        default:
          return monitoringError(`Tipo de consulta no soportado: ${params.queryType}`);
      }
    },
  };

  return { monitoring_insight: monitoringInsightTool, monitoring_query: monitoringQueryTool };
}

/**
 * Construye el health summary de las propiedades activas con mapeo GA4.
 * Se inyecta en el system prompt cuando `context === 'monitoring'`.
 * Lee los mismos datos que el dashboard vía `buildGa4Overview` y
 * `buildPropertyHealthView` (Fase 3).
 */
export async function buildMonitoringHealthSummary(
  accessible: Array<{ propertyAlias: string; role: PropertyRole }>,
  activePropertyAliases?: string[]
): Promise<string> {
  const active = accessible.filter((a) => activePropertyAliases?.includes(a.propertyAlias));
  if (active.length === 0) {
    return '## Estado actual de las propiedades\n\nNo hay propiedades activas con acceso a monitoreo en esta conversación.';
  }

  const activeAliases = active.map((a) => a.propertyAlias);
  const mappings = await listGa4PropertyMappingsForAliases(activeAliases);
  if (mappings.length === 0) {
    return '## Estado actual de las propiedades\n\nNinguna de las propiedades elegidas tiene una propiedad de GA4 conectada.';
  }

  const overview = await buildGa4Overview(mappings);
  if (overview.length === 0) {
    return '## Estado actual de las propiedades\n\nTodavía no hay datos de salud disponibles para estas propiedades.';
  }

  const lines: string[] = ['## Estado actual de las propiedades\n'];

  for (const entry of overview) {
    const linkLabel =
      entry.linkState === 'active' ? 'conectada' : entry.linkState === 'warning' ? 'vencida' : 'desconectada';
    const staleLabel = entry.collectorStale ? ', datos desactualizados' : '';

    lines.push(`### ${entry.propertyAlias} (${linkLabel}${staleLabel})`);

    if (entry.criticalCount > 0) lines.push(`- Eventos fallidos: ${entry.criticalCount}`);
    if (entry.attentionCount > 0) lines.push(`- Eventos degradados: ${entry.attentionCount}`);
    if (entry.growthCount > 0) lines.push(`- Eventos atípicos: ${entry.growthCount}`);
    if (entry.criticalCount === 0 && entry.attentionCount === 0 && entry.growthCount === 0) {
      lines.push('- Todos los eventos están activos');
    }

    // Detalle de eventos anormales
    try {
      const mapping = mappings.find((m) => m.propertyAlias === entry.propertyAlias);
      if (mapping) {
        const health = await buildPropertyHealthView(mapping);
        const abnormal = health.events.filter(
          (e) => e.severity === 'critical' || e.severity === 'attention' || e.severity === 'growth'
        );
        for (const event of abnormal) {
          const severityLabel =
            event.severity === 'critical'
              ? 'FALLIDO'
              : event.severity === 'attention'
                ? 'DEGRADADO'
                : 'ATÍPICO';
          const variation =
            event.variationPct !== null
              ? `${event.variationPct > 0 ? '+' : ''}${event.variationPct.toFixed(0)}%`
              : 'N/A';
          lines.push(
            `  - ${event.eventName}: ${severityLabel} (${event.count.toLocaleString()} eventos, variación ${variation})`
          );
        }

        // Fase 7: métricas de negocio del día actual
        const today = new Date().toISOString().slice(0, 10);
        try {
          const metrics = await buildPropertyMetricsSummary(mapping, today, today);
          if (metrics.totalActiveUsers > 0 || metrics.totalSessions > 0) {
            lines.push(
              `  - Métricas hoy: ${metrics.totalActiveUsers} usuarios, ${metrics.totalSessions} sesiones, $${metrics.totalRevenue.toFixed(2)} revenue, ${metrics.totalConversions} conversiones`
            );
          }
        } catch (error) {
          // No se traga el error: si GA4 está caído o el mapping falla, el modelo
          // recibiría un "estado actual" incompleto y respondería como si no
          // hubiera problemas. Se loguea para poder diagnosticarlo (auditoría
          // 2026-09-19).
          monitoringLog.warn(
            { err: error, propertyAlias: entry.propertyAlias },
            'no se pudieron leer las métricas de GA4 para el resumen del chat'
          );
        }
      }
    } catch (error) {
      monitoringLog.warn(
        { err: error, propertyAlias: entry.propertyAlias },
        'no se pudo leer el detalle de GA4 para el resumen del chat'
      );
    }

    lines.push('');
  }

  return lines.join('\n');
}
