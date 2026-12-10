'use client';

import { Badge } from './ui/badge';
import { cn } from '../lib/utils';

export type ApprovalFilterValue = 'all' | 'added' | 'modified' | 'removed';

export interface ApprovalFilterOption {
  value: ApprovalFilterValue;
  label: string;
  count: number;
  variant: 'default' | 'success' | 'warning' | 'destructive' | 'info';
}

/** Chips de filtro por bucket de publicación (Agregados/Modificados/Eliminados) — misma UI que PendingFilterChips de Pendientes: píldoras redondas con cuenta en el mismo renglón que el título del panel. Un tag de Custom HTML es un tag más: vive en el bucket que le toque, nunca en una pestaña propia. */
export function ApprovalFilterChips({
  options,
  value,
  onChange,
}: {
  options: ApprovalFilterOption[];
  value: ApprovalFilterValue;
  onChange: (filter: ApprovalFilterValue) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            'flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
            value === option.value
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground'
          )}
        >
          {option.label}
          <Badge
            variant={value === option.value ? 'default' : option.variant}
            className={value === option.value ? 'bg-primary-foreground/20 text-primary-foreground' : undefined}
          >
            {option.count}
          </Badge>
        </button>
      ))}
    </div>
  );
}