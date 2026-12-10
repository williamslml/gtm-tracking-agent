/**
 * Cuándo toca validar (catalog/validation/schedule.ts): frecuencia por
 * propiedad con excepción por evento y recuperación de UNA sola validación por
 * evento aunque la app haya estado cerrada varios días.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FREQUENCY_HOURS,
  DUE_TOLERANCE_MS,
  effectiveFrequencyHours,
  isDue,
  isFrequencyHours,
  selectDueEvents,
} from '../src/catalog/validation/schedule.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe('frecuencia', () => {
  it('solo admite 1, 6, 12 y 24 horas', () => {
    expect([1, 6, 12, 24].every(isFrequencyHours)).toBe(true);
    expect(isFrequencyHours(2)).toBe(false);
    expect(isFrequencyHours('24')).toBe(false);
  });

  it('la del evento manda sobre la de la propiedad, y por defecto son 24 h', () => {
    expect(effectiveFrequencyHours(1, 12)).toBe(1);
    expect(effectiveFrequencyHours(null, 12)).toBe(12);
    expect(effectiveFrequencyHours(null, null)).toBe(DEFAULT_FREQUENCY_HOURS);
    expect(DEFAULT_FREQUENCY_HOURS).toBe(24);
    // Un valor inválido guardado se ignora en vez de romper la programación.
    expect(effectiveFrequencyHours(7, 3)).toBe(24);
  });
});

describe('isDue', () => {
  it('nunca validado → vencido', () => {
    expect(isDue(null, 24, NOW)).toBe(true);
  });

  it('respeta la frecuencia, con un margen de unos minutos para no saltar una vuelta', () => {
    expect(isDue(ago(23 * HOUR), 24, NOW)).toBe(false);
    expect(isDue(ago(24 * HOUR - DUE_TOLERANCE_MS + 1000), 24, NOW)).toBe(true);
    expect(isDue(ago(HOUR - 2 * 60 * 1000), 1, NOW)).toBe(true);
    expect(isDue(ago(HOUR - 10 * 60 * 1000), 1, NOW)).toBe(false);
  });
});

describe('selectDueEvents', () => {
  it('tras 7 días con la app cerrada, cada evento vencido entra UNA sola vez (no una por período perdido)', () => {
    const sevenDays = 7 * 24 * HOUR;
    const events = [
      { catalogEventId: 'cada-hora', lastAttemptAt: ago(sevenDays), frequencyHours: 1 },
      { catalogEventId: 'diario', lastAttemptAt: ago(sevenDays), frequencyHours: 24 },
      { catalogEventId: 'al-dia', lastAttemptAt: ago(HOUR / 2), frequencyHours: 24 },
    ];
    const due = selectDueEvents(events, NOW);
    expect(due.map((event) => event.catalogEventId).sort()).toEqual(['cada-hora', 'diario']);
    expect(new Set(due.map((event) => event.catalogEventId)).size).toBe(due.length);
  });

  it('ordena del más atrasado al menos atrasado, con los nunca validados primero', () => {
    const due = selectDueEvents(
      [
        { catalogEventId: 'poco', lastAttemptAt: ago(25 * HOUR), frequencyHours: 24 },
        { catalogEventId: 'nunca', lastAttemptAt: null, frequencyHours: 24 },
        { catalogEventId: 'mucho', lastAttemptAt: ago(30 * HOUR), frequencyHours: 1 },
        { catalogEventId: 'nunca-2', lastAttemptAt: null, frequencyHours: 1 },
      ],
      NOW
    );
    expect(due.slice(0, 2).map((event) => event.catalogEventId).sort()).toEqual(['nunca', 'nunca-2']);
    expect(due.slice(2).map((event) => event.catalogEventId)).toEqual(['mucho', 'poco']);
  });
});
