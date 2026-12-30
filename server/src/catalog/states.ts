/** Estado de un evento en catálogo, consultas, exportaciones y monitoreo. */
export type EventState = 'active' | 'paused' | 'deleted' | 'pending';

/** Salud en GA4. Solo la tiene lo publicado sin pausar. */
export type EventHealth = 'ok' | 'degraded' | 'failed' | 'no_data';

export const EVENT_STATE_LABEL: Record<EventState, string> = {
  active: 'Activo',
  paused: 'Pausado',
  deleted: 'Eliminado',
  pending: 'Pendiente',
};

export const EVENT_HEALTH_LABEL: Record<EventHealth, string> = {
  ok: 'Correcto',
  degraded: 'Degradado',
  failed: 'Fallido',
  no_data: 'Sin datos',
};
