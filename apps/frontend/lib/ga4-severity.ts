import type { Ga4Severity, Ga4LinkState } from '../hooks/use-ga4-monitoring';
import type { BadgeProps } from '../components/ui/badge';
import { EVENT_STATUS_LABEL } from './event-status';
import type { EventStatus } from './types';

/**
 * Severidad del Monitoreo → estado de una palabra, el mismo que en el Catálogo
 * (decisión del usuario, 2026-12-06; ver lib/event-status.ts). Una subida
 * atípica sigue siendo un evento que llega: «Activo», con su aviso aparte.
 */
export function statusFromSeverity(severity: Ga4Severity): EventStatus {
  switch (severity) {
    case 'critical':
      return 'fallido';
    case 'attention':
      return 'degradado';
    case 'growth':
    case 'normal':
      return 'activo';
    default:
      return 'inactivo';
  }
}

export function severityLabel(severity: Ga4Severity): string {
  return EVENT_STATUS_LABEL[statusFromSeverity(severity)];
}

export function severityBadgeVariant(severity: Ga4Severity): BadgeProps['variant'] {
  switch (severity) {
    case 'critical':
      return 'destructive';
    case 'attention':
      return 'warning';
    case 'growth':
      return 'info';
    case 'normal':
      return 'success';
    default:
      return 'default';
  }
}

export const LINK_STATE_LABEL: Record<Ga4LinkState, string> = {
  active: 'Conectada',
  warning: 'Vencida',
  disconnected: 'Desconectada',
};

export function linkStateBadgeVariant(state: Ga4LinkState): BadgeProps['variant'] {
  switch (state) {
    case 'active':
      return 'success';
    case 'warning':
      return 'warning';
    case 'disconnected':
      return 'destructive';
  }
}
