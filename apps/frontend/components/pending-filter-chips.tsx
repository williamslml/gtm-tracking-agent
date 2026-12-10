'use client';

import { contextQaBadge, contextQaStatus, type ContextQaStatus } from '../lib/context-qa-status';
import type { TagContext } from '../lib/tag-context';
import type { EntityStatusBadge } from './entity-status-table';
import { Badge } from './ui/badge';
import { cn } from '../lib/utils';

/** Un contexto es elegible para correr QA si su tag tiene un pending item en pending/in_review/manual_required/rechazado — mismo criterio que apps/backend/src/qa/routes.ts. */
export function isContextQaEligible(context: TagContext): boolean {
  const item = context.tag.pendingItem;
  if (!item) return false;
  return (
    item.qaStatus === 'pending' ||
    item.qaStatus === 'in_review' ||
    item.qaStatus === 'manual_required' ||
    (item.rejectedAt ?? null) !== null
  );
}

export type PendingFilterValue = 'all' | ContextQaStatus;

const FILTERS: { value: PendingFilterValue; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'pending', label: 'Pendientes' },
  { value: 'approved', label: 'Aprobados' },
  { value: 'in_review', label: 'En revisión' },
  { value: 'manual_required', label: 'Bloqueados' },
  { value: 'rejected', label: 'Rechazados' },
];

const FILTER_COUNT_VARIANT: Record<PendingFilterValue, 'default' | 'success' | 'warning' | 'destructive' | 'info'> = {
  all: 'default',
  pending: 'info',
  approved: 'success',
  in_review: 'warning',
  manual_required: 'destructive',
  rejected: 'destructive',
  paused: 'default',
};

/** Etiqueta corta del badge de fila/chip — deliberadamente "Revisión"/"Bloqueado" en vez de las etiquetas largas de lib/qa-status.ts (mismo criterio que qa-evidence-dialog.tsx: esta sección tiene su propio vocabulario, distinto del badge global). */
const ROW_STATUS_LABEL: Partial<Record<ContextQaStatus, string>> = { in_review: 'Revisión', manual_required: 'Bloqueado' };

/** Badge de fila para la tabla de Pendientes (`EntityStatusTable`'s `badgeFor`) — estado de QA del contexto. */
export function pendingRowBadge(context: TagContext): EntityStatusBadge | null {
  const status = contextQaStatus(context);
  if (!status) return null;
  const badge = contextQaBadge(status);
  return { ...badge, label: ROW_STATUS_LABEL[status] ?? badge.label };
}

export function filterContexts(contexts: TagContext[], filter: PendingFilterValue): TagContext[] {
  return filter === 'all' ? contexts : contexts.filter((context) => contextQaStatus(context) === filter);
}

/** Chips de filtro por estado del contexto (Todos/Pendientes/Aprobados/Revisión/Rechazados) — mismo renglón que el título del panel. Exclusivo de Pendientes: Aprobación agrupa por Agregados/Modificados/Eliminados/HTML personalizado con `ApprovalFilterChips` (misma UI, distinto vocabulario). */
export function PendingFilterChips({
  contexts,
  value,
  onChange,
}: {
  contexts: TagContext[];
  value: PendingFilterValue;
  onChange: (filter: PendingFilterValue) => void;
}) {
  const counts: Record<PendingFilterValue, number> = {
    all: contexts.length,
    pending: 0,
    approved: 0,
    in_review: 0,
    manual_required: 0,
    rejected: 0,
    paused: 0,
  };
  for (const context of contexts) {
    const status = contextQaStatus(context);
    if (status) counts[status] += 1;
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {FILTERS.map(({ value: filterValue, label }) => (
        <button
          key={filterValue}
          type="button"
          onClick={() => onChange(filterValue)}
          className={cn(
            'flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors',
            value === filterValue
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground'
          )}
        >
          {label}
          <Badge
            variant={value === filterValue ? 'default' : FILTER_COUNT_VARIANT[filterValue]}
            className={value === filterValue ? 'bg-primary-foreground/20 text-primary-foreground' : undefined}
          >
            {counts[filterValue]}
          </Badge>
        </button>
      ))}
    </div>
  );
}
