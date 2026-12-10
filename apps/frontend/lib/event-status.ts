/**
 * Estado de una palabra de cada evento publicado, el mismo en Catálogo y en
 * Monitoreo (decisión del usuario, 2026-12-06). Espejo de
 * `apps/backend/src/catalog/validation/status.ts`.
 */
import type { BadgeProps } from '../components/ui/badge';
import type { CatalogEventHealth, EventStatus } from './types';

export const EVENT_STATUS_OPTIONS: EventStatus[] = ['activo', 'degradado', 'fallido', 'pendiente', 'inactivo'];

export const EVENT_STATUS_LABEL: Record<EventStatus, string> = {
  activo: 'Activo',
  degradado: 'Degradado',
  fallido: 'Fallido',
  pendiente: 'Pendiente',
  inactivo: 'Inactivo',
};

/** Qué significa cada estado, para el tooltip y la ayuda. */
export const EVENT_STATUS_DESCRIPTION: Record<EventStatus, string> = {
  activo: 'Llega con normalidad.',
  degradado: 'Llega mucho menos de lo esperado.',
  fallido: 'Dejó de llegar.',
  pendiente: 'Se está corrigiendo y espera validación o aprobación.',
  inactivo: 'Todavía no hay datos para evaluarlo.',
};

export function eventStatusBadgeVariant(status: EventStatus): BadgeProps['variant'] {
  switch (status) {
    case 'activo':
      return 'success';
    case 'degradado':
      return 'warning';
    case 'pendiente':
      return 'info';
    case 'fallido':
      return 'destructive';
    default:
      return 'default';
  }
}

/** Estado interno del Monitoreo de GA4 → estado de una palabra. */
export function statusFromMonitoring(status: CatalogEventHealth['ga4Status']): EventStatus {
  switch (status) {
    case 'normal':
      return 'activo';
    case 'degradado':
      return 'degradado';
    case 'caido':
      return 'fallido';
    default:
      return 'inactivo';
  }
}

export const FREQUENCY_OPTIONS_HOURS = [1, 6, 12, 24] as const;

export function frequencyLabel(hours: number): string {
  return hours === 1 ? 'Cada hora' : `Cada ${hours} horas`;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** «hace 5 minutos», «hace 3 horas», «hace 7 días». */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - Date.parse(iso));
  if (elapsed < MINUTE) return 'hace un momento';
  if (elapsed < HOUR) {
    const minutes = Math.floor(elapsed / MINUTE);
    return minutes === 1 ? 'hace 1 minuto' : `hace ${minutes} minutos`;
  }
  if (elapsed < DAY) {
    const hours = Math.floor(elapsed / HOUR);
    return hours === 1 ? 'hace 1 hora' : `hace ${hours} horas`;
  }
  const days = Math.floor(elapsed / DAY);
  return days === 1 ? 'hace 1 día' : `hace ${days} días`;
}

/** «Última validación: hace N días», o el aviso de que todavía no hubo ninguna. */
export function lastValidationLabel(health: Pick<CatalogEventHealth, 'lastAttemptAt' | 'queued'> | null | undefined, now?: number): string {
  if (health?.queued) return 'Validando…';
  if (!health?.lastAttemptAt) return 'Sin validar todavía';
  return `Última validación: ${relativeTime(health.lastAttemptAt, now)}`;
}

export const CHECKED_VIA_LABEL: Record<NonNullable<CatalogEventHealth['lastCheckedVia']>, string> = {
  datalayer: 'Se revisó el dataLayer de la página.',
  network: 'Se revisó el envío a la plataforma.',
  both: 'Se revisaron el dataLayer y el envío a la plataforma.',
};
