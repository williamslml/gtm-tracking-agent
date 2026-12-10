import type { PendingItemQaStatus } from './types';

export const QA_STATUS_LABEL: Record<PendingItemQaStatus, string> = {
  pending: 'Pendiente',
  approved: 'Aprobado',
  in_review: 'En revisión',
  paused: 'Pausado',
  manual_required: 'Bloqueado',
};

export const QA_STATUS_BADGE_VARIANT: Record<
  PendingItemQaStatus,
  'default' | 'success' | 'warning' | 'destructive' | 'info'
> = {
  pending: 'info',
  approved: 'success',
  in_review: 'warning',
  paused: 'default',
  manual_required: 'destructive',
};
