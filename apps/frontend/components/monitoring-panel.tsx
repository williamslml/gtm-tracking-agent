'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import { useGa4Overview, useGa4PropertyHealth, useGa4EventTrend, useGa4PropertyMetrics } from '../hooks/use-ga4-monitoring';
import { formatDateHour, formatHourOnly } from '../lib/ga4-format';
import { statusFromSeverity, LINK_STATE_LABEL, linkStateBadgeVariant } from '../lib/ga4-severity';
import { useCatalog } from '../hooks/use-catalog';
import { EventStatusBadge } from './event-status-badge';
import { EventValidationActions } from './event-validation-actions';
import type { CatalogRow } from '../lib/types';
import { useCurrentUser } from '../hooks/use-current-user';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';
import { PageContainer, PageHeader, PageSkeleton } from './page-layout';
import { ErrorState } from './error-state';
import { EmptyState } from './empty-state';
import { Delta } from './charts/delta';
import { AreaChart as MonitoringAreaChart } from './charts/area-chart';
import { TimeRangeSelector, hoursFromTimeRange, type TimeRange } from './monitoring-time-range';
import { MonitoringChartCard, type SavedChart } from './monitoring-chart-card';
import { MonitoringChatWidget } from './monitoring-chat-widget';

const SAVED_CHARTS_KEY = 'monitoring-saved-charts';

/** Un elemento válido tiene que traer los campos que el render usa: si el
 *  storage quedó con otra forma (basura, `null`, un objeto suelto), se
 *  descarta en vez de dejar `savedCharts` con algo que no es array y romper
 *  el render con un `TypeError`. */
function isSavedChart(value: unknown): value is SavedChart {
  if (typeof value !== 'object' || value === null) return false;
  const chart = value as Record<string, unknown>;
  return (
    typeof chart.id === 'string' &&
    typeof chart.propertyAlias === 'string' &&
    typeof chart.eventName === 'string' &&
    typeof chart.createdAt === 'string'
  );
}

/** Cada cuenta del equipo tiene sus propios gráficos. */
function chartsKey(userId: string): string {
  return userId ? `${SAVED_CHARTS_KEY}:${userId}` : SAVED_CHARTS_KEY;
}

function loadSavedCharts(userId: string): SavedChart[] {
  if (typeof window === 'undefined') return [];
  try {
    // Los gráficos guardados antes de separarlos pasan a la primera cuenta que entra.
    const shared = localStorage.getItem(SAVED_CHARTS_KEY);
    if (userId && shared && localStorage.getItem(chartsKey(userId)) === null) {
      localStorage.setItem(chartsKey(userId), shared);
      localStorage.removeItem(SAVED_CHARTS_KEY);
    }
    const raw = localStorage.getItem(chartsKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isSavedChart) : [];
  } catch {
    return [];
  }
}

function saveSavedCharts(userId: string, charts: SavedChart[]): void {
  try {
    localStorage.setItem(chartsKey(userId), JSON.stringify(charts));
  } catch {
    // localStorage lleno o inaccesible
  }
}

/**
 * Pantalla "Monitoreo" (Fase 3 + Fase 5) — salud
 * operativa del tracking: qué se configuró en GTM vs. qué se observa en
 * GA4. Solo lectura (ni acá ni en ninguna pantalla de Monitoreo se
 * publica/edita GTM o GA4) — capa de observación, ver ancla 1-2 del plan.
 *
 * Fase 5: agrega selector de rango temporal, gráficos guardados en el
 * dashboard, y widget flotante de chat de monitoreo.
 */
export function MonitoringPanel() {
  const { data: overview, isLoading, isError, error, refetch } = useGa4Overview();
  const [selectedAlias, setSelectedAlias] = useState<string | null>(null);
  const [timeRange, setTimeRange] = useState<TimeRange>('48h');
  const { userId } = useCurrentUser();
  // Arranca vacío y se lee en el efecto: leer localStorage en el primer render
  // no coincide con lo que generó el servidor.
  const [savedCharts, setSavedCharts] = useState<SavedChart[]>([]);
  useEffect(() => setSavedCharts(loadSavedCharts(userId)), [userId]);

  function addChart(propertyAlias: string, eventName: string) {
    setSavedCharts((prev) => {
      const newChart: SavedChart = {
        id: `${propertyAlias}-${eventName}-${Date.now()}`,
        propertyAlias,
        eventName,
        createdAt: new Date().toISOString(),
      };
      const updated = [...prev, newChart];
      saveSavedCharts(userId, updated);
      return updated;
    });
  }

  function removeChart(id: string) {
    // Actualización funcional: dos acciones rápidas seguidas (agregar y
    // borrar sin re-render en el medio) no se pisan entre sí.
    setSavedCharts((prev) => {
      const updated = prev.filter((c) => c.id !== id);
      saveSavedCharts(userId, updated);
      return updated;
    });
  }

  if (isLoading) {
    return <PageSkeleton />;
  }
  if (isError) {
    return (
      <PageContainer>
        <PageHeader title="Monitoreo" />
        <ErrorState
          message={error instanceof Error ? error.message : 'No se pudo cargar el Monitoreo.'}
          onRetry={() => refetch()}
        />
      </PageContainer>
    );
  }

  const rows = overview ?? [];
  // Una propiedad elegida que ya no está en la lista (desvinculada, otra organización) no se sigue mostrando.
  const activeAlias =
    (selectedAlias && rows.some((row) => row.propertyAlias === selectedAlias) ? selectedAlias : null) ??
    rows[0]?.propertyAlias ??
    null;

  return (
    <PageContainer className="gap-8">
      <PageHeader
        title="Monitoreo"
        description="Compara lo que se configuró en GTM con lo que realmente llega a GA4."
        actions={<TimeRangeSelector value={timeRange} onChange={setTimeRange} />}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={AlertTriangle}
          message="Ninguna propiedad tiene todavía una propiedad de GA4 conectada. Conéctala en Ajustes con el botón GA4 de la propiedad."
        />
      ) : (
        <>
          {/* Propiedades como grilla de tarjetas seleccionables (antes, una fila a lo ancho por propiedad). */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((row) => (
              <Card
                key={row.propertyAlias}
                role="button"
                tabIndex={0}
                aria-pressed={row.propertyAlias === activeAlias}
                onClick={() => setSelectedAlias(row.propertyAlias)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setSelectedAlias(row.propertyAlias);
                  }
                }}
                className={
                  'flex cursor-pointer flex-col gap-3 p-4 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring' +
                  (row.propertyAlias === activeAlias ? ' border-primary bg-primary/5 ring-1 ring-primary/40' : '')
                }
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-foreground">{row.propertyAlias}</p>
                  <Badge variant={linkStateBadgeVariant(row.linkState)}>{LINK_STATE_LABEL[row.linkState]}</Badge>
                  {row.collectorStale && (
                    <Badge variant="warning" title="Los datos no se actualizan desde hace un rato">
                      Sin datos recientes
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {row.criticalCount > 0 && <Badge variant="destructive">{row.criticalCount} fallidos</Badge>}
                  {row.attentionCount > 0 && <Badge variant="warning">{row.attentionCount} degradados</Badge>}
                  {row.growthCount > 0 && <Badge variant="info">{row.growthCount} en alza</Badge>}
                  {row.criticalCount === 0 && row.attentionCount === 0 && row.growthCount === 0 && (
                    <Badge variant="success">Activo</Badge>
                  )}
                </div>
              </Card>
            ))}
          </div>

          {/* KPIs de negocio arriba del detalle: es lo primero que se busca al entrar (antes quedaban al final, debajo de toda la lista de eventos). */}
          {activeAlias && <MetricsSummary propertyAlias={activeAlias} />}

          {/* `key`: el evento abierto es de esta propiedad; al cambiarla se cierra. */}
          {activeAlias && (
            <PropertyDetail key={activeAlias} propertyAlias={activeAlias} timeRange={timeRange} onAddChart={addChart} />
          )}
        </>
      )}

      {savedCharts.length > 0 && (
        <div className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-foreground">Gráficos guardados</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            {savedCharts.map((chart) => (
              <MonitoringChartCard key={chart.id} chart={chart} timeRange={timeRange} onRemove={removeChart} />
            ))}
          </div>
        </div>
      )}

      <MonitoringChatWidget />
    </PageContainer>
  );
}

/**
 * Fase 7 — KPIs de métricas de negocio para la propiedad activa.
 * Muestra usuarios, sesiones, revenue y conversiones del día actual.
 */
function MetricsSummary({ propertyAlias }: { propertyAlias: string }) {
  // Fecha local: en UTC, por la noche ya sería «mañana».
  const today = new Date().toLocaleDateString('en-CA');
  const { data: metrics, isLoading, isError, refetch } = useGa4PropertyMetrics(propertyAlias, today, today);

  if (isLoading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (isError) {
    return <ErrorState message="No se pudieron cargar las métricas de hoy." onRetry={() => void refetch()} />;
  }

  if (!metrics || (metrics.totalActiveUsers === 0 && metrics.totalSessions === 0)) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-base font-semibold text-foreground">Métricas de negocio de {propertyAlias}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="flex flex-col gap-1 p-4">
          <p className="text-xs text-muted-foreground">Usuarios activos</p>
          <p className="text-2xl font-semibold text-foreground">{metrics.totalActiveUsers.toLocaleString()}</p>
        </Card>
        <Card className="flex flex-col gap-1 p-4">
          <p className="text-xs text-muted-foreground">Sesiones</p>
          <p className="text-2xl font-semibold text-foreground">{metrics.totalSessions.toLocaleString()}</p>
        </Card>
        <Card className="flex flex-col gap-1 p-4">
          <p className="text-xs text-muted-foreground">Ingresos</p>
          <p className="text-2xl font-semibold text-foreground">{metrics.totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
        </Card>
        <Card className="flex flex-col gap-1 p-4">
          <p className="text-xs text-muted-foreground">Conversiones</p>
          <p className="text-2xl font-semibold text-foreground">{metrics.totalConversions.toLocaleString()}</p>
        </Card>
      </div>
    </div>
  );
}

function PropertyDetail({
  propertyAlias,
  timeRange,
  onAddChart,
}: {
  propertyAlias: string;
  timeRange: TimeRange;
  onAddChart: (propertyAlias: string, eventName: string) => void;
}) {
  const { data: health, isLoading, isError, error, refetch } = useGa4PropertyHealth(propertyAlias);
  const [trendEvent, setTrendEvent] = useState<string | null>(null);
  // El mismo evento en el Catálogo: su estado «Pendiente» y las acciones
  // «Volver a validar» y «Corregir» salen de ahí.
  const catalog = useCatalog({ propertyAlias, status: 'active' });
  const catalogRowFor = (eventName: string): CatalogRow | undefined =>
    (Array.isArray(catalog.data) ? catalog.data : []).find((row) => row.eventName === eventName && row.status === 'active');

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (isError) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : 'No se pudo cargar el detalle de la propiedad.'}
        onRetry={() => refetch()}
      />
    );
  }
  if (!health) {
    return (
      <EmptyState
        icon={AlertTriangle}
        message={`"${propertyAlias}" todavía no tiene una propiedad de GA4 conectada.`}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">{propertyAlias}</h2>
        <p className="text-xs text-muted-foreground">Última hora medida: {formatDateHour(health.dateHour)}</p>
      </div>

      {/* En xl la tendencia del evento elegido se muestra al costado de la lista, junto al evento, en vez de al final. */}
      <div className={trendEvent ? 'grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]' : 'flex flex-col'}>

      {health.events.length === 0 ? (
        <EmptyState icon={AlertTriangle} message="Todavía no hay ningún evento monitoreado en esta propiedad." />
      ) : (
        <Card className="divide-y divide-border overflow-hidden">
          {health.events.map((event) => (
            <div
              key={event.eventName}
              role="button"
              tabIndex={0}
              aria-pressed={trendEvent === event.eventName}
              onClick={() => setTrendEvent(event.eventName)}
              onKeyDown={(keyboardEvent) => {
                if (keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ') {
                  keyboardEvent.preventDefault();
                  setTrendEvent(event.eventName);
                }
              }}
              className={
                'flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring' +
                (trendEvent === event.eventName ? ' bg-primary/5' : '')
              }
            >
              <div className="flex min-w-0 items-center gap-2">
                <p className="truncate text-sm font-medium text-foreground">{event.eventName}</p>
                <EventStatusBadge
                  status={catalogRowFor(event.eventName)?.health?.status === 'pendiente' ? 'pendiente' : statusFromSeverity(event.severity)}
                  className="min-w-0"
                />
                {event.severity === 'growth' && <Badge variant="info">En alza</Badge>}
                {event.outOfSetByCapacity && (
                  <Badge title="No entró al muestreo de esta corrida por el límite de eventos monitoreados">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                  </Badge>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {(event.severity === 'critical' || event.severity === 'attention') && catalogRowFor(event.eventName) && (
                  <EventValidationActions row={catalogRowFor(event.eventName)!} />
                )}
                <p className="text-sm text-foreground">{event.count.toLocaleString()}</p>
                <Delta variationPct={event.variationPct} />
              </div>
            </div>
          ))}
        </Card>
      )}

      {trendEvent && (
        <div className="xl:sticky xl:top-6">
          <EventTrendChart
            propertyAlias={propertyAlias}
            eventName={trendEvent}
            timeRange={timeRange}
            onAddChart={() => onAddChart(propertyAlias, trendEvent)}
            catalogRow={catalogRowFor(trendEvent)}
          />
        </div>
      )}
      </div>
    </div>
  );
}

function EventTrendChart({
  propertyAlias,
  eventName,
  timeRange,
  onAddChart,
  catalogRow,
}: {
  propertyAlias: string;
  eventName: string;
  timeRange: TimeRange;
  onAddChart: () => void;
  catalogRow?: CatalogRow;
}) {
  const { data: series, isLoading, isError, refetch } = useGa4EventTrend(
    propertyAlias,
    eventName,
    hoursFromTimeRange(timeRange)
  );

  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-foreground">Tendencia de {eventName}</p>
        <button
          type="button"
          onClick={onAddChart}
          className="text-xs text-primary underline-offset-4 hover:underline"
        >
          Agregar al tablero
        </button>
      </div>
      {catalogRow?.health && (
        <div className="flex flex-col gap-1">
          <EventValidationActions row={catalogRow} showLastValidation />
          {catalogRow.health.reason && <p className="text-xs text-muted-foreground">{catalogRow.health.reason}</p>}
        </div>
      )}
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : isError ? (
        <ErrorState message="No se pudo cargar la tendencia de este evento." onRetry={() => void refetch()} />
      ) : !series || series.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Todavía no hay suficiente historial para graficar.
        </p>
      ) : (
        <MonitoringAreaChart
          data={series.map((point) => ({ hour: formatHourOnly(point.dateHour, hoursFromTimeRange(timeRange) > 24), count: point.count }))}
          index="hour"
          categories={['count']}
          colors={['primary']}
        />
      )}
    </Card>
  );
}
