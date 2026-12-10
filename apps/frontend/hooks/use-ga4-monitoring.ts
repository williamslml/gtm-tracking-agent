'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

// Espejo de apps/backend/src/ga4/property-mapping.ts (Ga4MappingState) — capa
// del VÍNCULO GTM↔GA4 (ancla 8), independiente del estado por evento.
export type Ga4LinkState = 'active' | 'warning' | 'disconnected';

// Espejo de apps/backend/src/ga4/evaluator.ts (EventHealthStatus).
export type Ga4EventStatus = 'sin_datos' | 'normal' | 'degradado' | 'caido';

// Espejo de apps/backend/src/ga4/views.ts (Ga4AlertSeverity) — `null` cuando
// el evento está en `sin_datos` (nunca cuenta como "normal").
export type Ga4Severity = 'critical' | 'attention' | 'growth' | 'normal' | null;

export interface Ga4EventKpi {
  eventName: string;
  count: number;
  previousCount: number;
  variationPct: number | null;
  status: Ga4EventStatus;
  anomalousRise: boolean;
  severity: Ga4Severity;
  outOfSetByCapacity: boolean;
}

export interface Ga4PropertyHealth {
  propertyAlias: string;
  linkState: Ga4LinkState;
  dateHour: string;
  collectorStale: boolean;
  events: Ga4EventKpi[];
}

export interface Ga4OverviewEntry {
  propertyAlias: string;
  linkState: Ga4LinkState;
  collectorStale: boolean;
  dateHour: string;
  criticalCount: number;
  attentionCount: number;
  growthCount: number;
  outOfSetCount: number;
}

// Mismo intervalo que `use-pending-items.ts` (5s) sería demasiado agresivo
// acá — el collector corre horario (`ga4/inngest-functions.ts`), así que
// refrescar cada pocos segundos no trae datos nuevos, solo carga al backend.
// 60s alcanza para reflejar una corrida nueva sin que el usuario recargue.
const GA4_REFETCH_INTERVAL_MS = 60_000;

/** Resumen cross-propiedad — `GET /api/ga4/health`, acotado server-side a `listAccessibleProperties` (Fase 3). Solo incluye propiedades que ya tienen mapeo GA4. */
export function useGa4Overview() {
  return useQuery({
    queryKey: ['ga4-overview'],
    queryFn: () => api.get<Ga4OverviewEntry[]>('/ga4/health'),
    refetchInterval: GA4_REFETCH_INTERVAL_MS,
  });
}

/** Detalle de una propiedad puntual — `GET /api/properties/:alias/ga4/health`. `null` (del backend) si esa propiedad no tiene mapeo GA4 todavía. */
export function useGa4PropertyHealth(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['ga4-health', propertyAlias],
    queryFn: () => api.get<Ga4PropertyHealth | null>(`/properties/${propertyAlias}/ga4/health`),
    enabled: propertyAlias !== null,
    refetchInterval: GA4_REFETCH_INTERVAL_MS,
  });
}

export interface Ga4TrendPoint {
  dateHour: string;
  count: number;
}

/**
 * Serie de tendencia de UN evento — bajo demanda (se pide recién al abrir el
 * detalle de ese evento en el dashboard, nunca para los ~30 eventos de golpe).
 * `hours` opcional — el backend ya lo soporta (tope 168 = 7 días, ver
 * `ga4/routes.ts`) pero hasta este fix ningún caller se lo mandaba: el
 * `TimeRangeSelector` de `monitoring-panel.tsx` cambiaba de estado sin que
 * ninguna consulta lo reflejara (bug real de auditoría).
 */
export function useGa4EventTrend(propertyAlias: string | null, eventName: string | null, hours?: number) {
  return useQuery({
    queryKey: ['ga4-trend', propertyAlias, eventName, hours],
    queryFn: () =>
      api.get<Ga4TrendPoint[]>(
        `/properties/${propertyAlias}/ga4/health/trend?eventName=${encodeURIComponent(eventName!)}${hours ? `&hours=${hours}` : ''}`
      ),
    enabled: propertyAlias !== null && eventName !== null,
  });
}

// ── Fase 7: métricas de negocio + segmentación ──────────────────────────

export interface Ga4PropertyMetrics {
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

export interface Ga4EventSegmentation {
  propertyAlias: string;
  eventName: string;
  byDevice: { name: string; count: number }[];
  byPlatform: { name: string; count: number }[];
}

/** Métricas agregadas de negocio (users, sessions, revenue, conversions) para una propiedad en un rango de fechas. */
export function useGa4PropertyMetrics(propertyAlias: string | null, startDate: string, endDate: string) {
  return useQuery({
    queryKey: ['ga4-metrics', propertyAlias, startDate, endDate],
    queryFn: () =>
      api.get<Ga4PropertyMetrics>(
        `/properties/${propertyAlias}/ga4/metrics?startDate=${startDate}&endDate=${endDate}`
      ),
    enabled: propertyAlias !== null && startDate !== '' && endDate !== '',
  });
}

/** Segmentación de un evento por device y platform. */
export function useGa4EventSegmentation(propertyAlias: string | null, eventName: string | null, hours = 48) {
  return useQuery({
    queryKey: ['ga4-segments', propertyAlias, eventName, hours],
    queryFn: () =>
      api.get<Ga4EventSegmentation>(
        `/properties/${propertyAlias}/ga4/segments?eventName=${encodeURIComponent(eventName!)}&hours=${hours}`
      ),
    enabled: propertyAlias !== null && eventName !== null,
  });
}
