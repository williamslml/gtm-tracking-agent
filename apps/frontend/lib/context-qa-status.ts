/**
 * Estado de QA del CONTEXTO completo:
 * el QA pasa sobre el conjunto Tag → Parámetros → Variables → Trigger, nunca
 * sobre una pieza suelta. Acá se agrega el estado de las piezas del contexto
 * que tienen pending item:
 *
 * 1. `rejected` (marca rejectedAt) gana sobre todo.
 * 2. `in_review` gana sobre pendiente/aprobado.
 * 3. `pending` gana sobre aprobado.
 * 4. `approved` es el estado "sano" de todo el contexto.
 *
 * Las piezas SIN pending item se ignoran (legado/adoptado, ver regla del
 * gate de publicación "solo pasan los aprobados"); si NINGUNA pieza tiene
 * pending item, el contexto no tiene estado de QA (null).
 *
 * Esto es el agregado de transición de la Fase 1: cuando el backend registre
 * solo contextos completos (Fase 2) el estado de cada pieza deja de existir
 * por separado y este helper colapsa a leer el item del tag nada más.
 */
import { CheckCircle2, CircleX, Clock, PauseCircle, ShieldAlert, TriangleAlert, type LucideIcon } from 'lucide-react';
import { QA_STATUS_BADGE_VARIANT, QA_STATUS_LABEL } from './qa-status';
import type { TagContext } from './tag-context';
import type { PendingItem, PendingItemQaStatus } from './types';

export type ContextQaStatus = PendingItemQaStatus | 'rejected';

/** Severidad para el "peor estado del contexto" — rechazo > revisión (manual_required/in_review, mismo nivel: ambos necesitan una decisión humana) > pendiente > aprobado. */
const SEVERITY: Record<ContextQaStatus, number> = {
  rejected: 5,
  in_review: 4,
  manual_required: 4,
  paused: 3,
  pending: 2,
  approved: 1,
};

export function contextQaStatus(context: TagContext): ContextQaStatus | null {
  const parts = [context.tag, context.triggers, context.variables]
    .flat()
    .map((row) => row.pendingItem)
    .filter((item): item is PendingItem => item !== undefined);

  let worst: ContextQaStatus | null = null;
  for (const part of parts) {
    const status: ContextQaStatus = part.rejectedAt ? 'rejected' : part.qaStatus;
    if (worst === null || SEVERITY[status] > SEVERITY[worst]) worst = status;
  }
  return worst;
}

export interface ContextQaBadge {
  label: string;
  variant: 'default' | 'success' | 'warning' | 'destructive' | 'info';
  icon: LucideIcon;
}

export function contextQaBadge(status: ContextQaStatus): ContextQaBadge {
  if (status === 'rejected') {
    return { label: 'Rechazado', variant: 'destructive', icon: CircleX };
  }
  return {
    label: QA_STATUS_LABEL[status],
    variant: QA_STATUS_BADGE_VARIANT[status],
    icon:
      status === 'approved'
        ? CheckCircle2
        : status === 'in_review'
          ? TriangleAlert
          : status === 'manual_required'
            ? ShieldAlert
            : status === 'paused'
              ? PauseCircle
              : Clock,
  };
}
