import { afterEach, describe, expect, it } from 'vitest';
import {
  EVENT_STATUS_LABEL,
  EVENT_STATUS_OPTIONS,
  eventStatusBadgeVariant,
  frequencyLabel,
  lastValidationLabel,
  relativeTime,
  statusFromMonitoring,
} from './event-status';
import { severityLabel, statusFromSeverity } from './ga4-severity';
import { consumeChatHandoff, saveChatHandoff } from './chat-handoff';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe('estados de una palabra', () => {
  it('son cinco y cada uno es una sola palabra', () => {
    expect(EVENT_STATUS_OPTIONS.map((status) => EVENT_STATUS_LABEL[status])).toEqual(['Activo', 'Degradado', 'Fallido', 'Pendiente', 'Inactivo']);
    for (const label of Object.values(EVENT_STATUS_LABEL)) expect(label).not.toMatch(/\s/);
  });

  it('alinean el Monitoreo (estado interno y severidad) con el Catálogo', () => {
    expect(statusFromMonitoring('normal')).toBe('activo');
    expect(statusFromMonitoring('degradado')).toBe('degradado');
    expect(statusFromMonitoring('caido')).toBe('fallido');
    expect(statusFromMonitoring('sin_datos')).toBe('inactivo');
    expect(statusFromMonitoring(null)).toBe('inactivo');
    expect(statusFromSeverity('critical')).toBe('fallido');
    expect(statusFromSeverity('attention')).toBe('degradado');
    expect(statusFromSeverity('growth')).toBe('activo');
    expect(statusFromSeverity(null)).toBe('inactivo');
    expect(severityLabel('critical')).toBe('Fallido');
  });

  it('el color va con la gravedad', () => {
    expect(eventStatusBadgeVariant('fallido')).toBe('destructive');
    expect(eventStatusBadgeVariant('activo')).toBe('success');
    expect(eventStatusBadgeVariant('degradado')).toBe('warning');
  });
});

describe('última validación', () => {
  it('muestra «hace N días» y los casos sin validar o en cola', () => {
    expect(relativeTime(ago(30 * 1000), NOW)).toBe('hace un momento');
    expect(relativeTime(ago(5 * 60 * 1000), NOW)).toBe('hace 5 minutos');
    expect(relativeTime(ago(3600 * 1000), NOW)).toBe('hace 1 hora');
    expect(relativeTime(ago(7 * 24 * 3600 * 1000), NOW)).toBe('hace 7 días');
    expect(lastValidationLabel({ lastAttemptAt: ago(7 * 24 * 3600 * 1000), queued: false }, NOW)).toBe('Última validación: hace 7 días');
    expect(lastValidationLabel({ lastAttemptAt: null, queued: false })).toBe('Sin validar todavía');
    expect(lastValidationLabel({ lastAttemptAt: null, queued: true })).toBe('Validando…');
  });

  it('nombra la frecuencia', () => {
    expect(frequencyLabel(1)).toBe('Cada hora');
    expect(frequencyLabel(24)).toBe('Cada 24 horas');
  });
});

describe('chat-handoff', () => {
  afterEach(() => sessionStorage.clear());

  it('se consume una sola vez', () => {
    saveChatHandoff({ text: 'Corrige el evento.', propertyAlias: 'sitio' }, NOW);
    expect(consumeChatHandoff(NOW + 1000)).toMatchObject({ text: 'Corrige el evento.', propertyAlias: 'sitio' });
    expect(consumeChatHandoff(NOW + 2000)).toBeNull();
  });

  it('un pedido vencido o dañado no se envía', () => {
    saveChatHandoff({ text: 'Viejo', propertyAlias: 'sitio' }, NOW);
    expect(consumeChatHandoff(NOW + 10 * 60 * 1000)).toBeNull();
    sessionStorage.setItem('chat-pending-handoff', '{roto');
    expect(consumeChatHandoff(NOW)).toBeNull();
    sessionStorage.setItem('chat-pending-handoff', JSON.stringify({ text: '', propertyAlias: 'x', createdAt: NOW }));
    expect(consumeChatHandoff(NOW)).toBeNull();
  });
});
