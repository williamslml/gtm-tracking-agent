'use client';

import { Trash2 } from 'lucide-react';
import { useGa4EventTrend, useGa4EventSegmentation } from '../hooks/use-ga4-monitoring';
import { formatHourOnly } from '../lib/ga4-format';
import { Card } from './ui/card';
import { Button } from './ui/button';
import { ErrorState } from './error-state';
import { Skeleton } from './ui/skeleton';
import { AreaChart as MonitoringAreaChart } from './charts/area-chart';
import { hoursFromTimeRange, type TimeRange } from './monitoring-time-range';

export interface SavedChart {
  id: string;
  propertyAlias: string;
  eventName: string;
  createdAt: string;
}

/** Una barra por item, ancho proporcional al máximo del grupo — mismo criterio visual en "Por dispositivo" y "Por plataforma". */
function SegmentBreakdown({ title, items }: { title: string; items: { name: string; count: number }[] }) {
  if (items.length === 0) return null;
  const max = Math.max(...items.map((item) => item.count));

  return (
    <div className="min-w-0">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <div className="flex flex-col gap-1">
        {items.map((item) => (
          <div key={item.name} className="flex items-center gap-2">
            <span className="w-16 shrink-0 truncate text-xs text-foreground">{item.name}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <span
                className="block h-full rounded-full bg-primary"
                style={{ width: `${max > 0 ? (item.count / max) * 100 : 0}%` }}
              />
            </span>
            <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{item.count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MonitoringChartCard({
  chart,
  timeRange,
  onRemove,
}: {
  chart: SavedChart;
  timeRange: TimeRange;
  onRemove: (id: string) => void;
}) {
  const hours = hoursFromTimeRange(timeRange);
  const { data: series, isLoading, isError, refetch } = useGa4EventTrend(chart.propertyAlias, chart.eventName, hours);
  const { data: segmentation } = useGa4EventSegmentation(chart.propertyAlias, chart.eventName, hours);

  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-center justify-between">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{chart.eventName}</p>
          <p className="text-xs text-muted-foreground">{chart.propertyAlias}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onRemove(chart.id)}
          aria-label={`Eliminar gráfico de ${chart.eventName}`}
          className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      {isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : isError ? (
        <ErrorState message="No se pudo cargar este gráfico." onRetry={() => void refetch()} />
      ) : !series || series.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Sin datos suficientes para graficar.
        </p>
      ) : (
        <MonitoringAreaChart
          data={series.map((point) => ({ hour: formatHourOnly(point.dateHour, hours > 24), count: point.count }))}
          index="hour"
          categories={['count']}
          colors={['primary']}
        />
      )}
      {segmentation && (segmentation.byDevice.length > 0 || segmentation.byPlatform.length > 0) && (
        <div className="grid grid-cols-2 gap-4 border-t border-border pt-3">
          <SegmentBreakdown title="Por dispositivo" items={segmentation.byDevice} />
          <SegmentBreakdown title="Por plataforma" items={segmentation.byPlatform} />
        </div>
      )}
    </Card>
  );
}
