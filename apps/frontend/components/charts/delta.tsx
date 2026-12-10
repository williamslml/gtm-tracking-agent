/**
 * Indicador de variación % de un KPI (equivalente al "Delta" de Tremor,
 * construido a mano — esta pantalla usa la copia literal del AreaChart de
 * Tremor Raw en `area-chart.tsx`, pero el Delta es un badge simple sin
 * dependencias de recharts, no un componente de gráfica). Positivo = éxito,
 * negativo = destructivo, `null`/0 = neutro — nunca asume que "sube" es bueno
 * o malo por sí solo, eso lo decide quien lo usa pasando `direction`.
 */
import { Minus, TrendingDown, TrendingUp } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface DeltaProps {
  /** `null` cuando no hay período previo para comparar (ver `variationPct` de `use-ga4-monitoring.ts`). */
  variationPct: number | null;
  className?: string;
}

export function Delta({ variationPct, className }: DeltaProps) {
  if (variationPct === null) {
    return (
      <span className={cn('inline-flex items-center gap-1 text-xs font-medium text-muted-foreground', className)}>
        <Minus className="h-3 w-3" aria-hidden="true" />
        Sin período previo
      </span>
    );
  }
  const rounded = Math.round(variationPct * 10) / 10;
  if (rounded === 0) {
    return (
      <span className={cn('inline-flex items-center gap-1 text-xs font-medium text-muted-foreground', className)}>
        <Minus className="h-3 w-3" aria-hidden="true" />
        Sin cambios
      </span>
    );
  }
  const isPositive = rounded > 0;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs font-medium',
        isPositive ? 'text-success' : 'text-destructive',
        className
      )}
    >
      {isPositive ? (
        <TrendingUp className="h-3 w-3" aria-hidden="true" />
      ) : (
        <TrendingDown className="h-3 w-3" aria-hidden="true" />
      )}
      {isPositive ? '+' : ''}
      {rounded}%
    </span>
  );
}
