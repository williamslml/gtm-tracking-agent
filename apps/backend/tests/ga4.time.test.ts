/**
 * apps/backend/src/ga4/time.ts — utilidades de tiempo del Monitoreo GA4
 * (Fase 2, D1/D7/G2/G3). Funciones puras, sin mocks — mismo criterio que
 * `lib/similarity.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  MATURE_HOURS,
  latestMatureDateHour,
  hourlyRunDateRange,
  censusDateRange,
  backfillDateRange,
  dayOfWeekAndHourFromDateHour,
  isMatureDateHour,
  expectedMatureDateHours,
  formatDateHour,
} from '../src/ga4/time.js';

// 2026-09-12T02:30:00Z = 2026-09-11 21:30 en America/Lima (UTC-5, sin DST).
const NOW = new Date('2026-09-12T02:30:00Z');
const TZ = 'America/Lima';

describe('latestMatureDateHour', () => {
  it(`resta ${MATURE_HOURS} horas a la hora local truncada`, () => {
    // 21:30 local truncado a la hora = 21:00, menos 4h = 17:00 del mismo día.
    expect(latestMatureDateHour(NOW, TZ)).toBe('2026091117');
  });
});

describe('hourlyRunDateRange', () => {
  it('cubre "ayer + hoy" en la tz de la propiedad', () => {
    expect(hourlyRunDateRange(NOW, TZ)).toEqual({ startDate: '2026-09-10', endDate: '2026-09-11' });
  });
});

describe('censusDateRange', () => {
  it('cubre 7 días cerrados en el día de la última hora madura', () => {
    expect(censusDateRange(NOW, TZ)).toEqual({ startDate: '2026-09-05', endDate: '2026-09-11' });
  });
});

describe('backfillDateRange', () => {
  it('cubre ~14 días hacia atrás desde hoy', () => {
    const range = backfillDateRange(NOW, TZ);
    expect(range.endDate).toBe('2026-09-11');
    expect(range.startDate).toBe('2026-08-28');
  });
});

describe('dayOfWeekAndHourFromDateHour', () => {
  it('extrae día-de-semana (0=domingo) y hora sin volver a tocar tz', () => {
    // 2026-09-12 es sábado.
    expect(dayOfWeekAndHourFromDateHour('2026091203')).toEqual({ dayOfWeek: 6, hour: 3 });
  });
});

describe('isMatureDateHour', () => {
  it('una hora igual o anterior a la madura es madura', () => {
    expect(isMatureDateHour('2026091117', NOW, TZ)).toBe(true);
    expect(isMatureDateHour('2026091100', NOW, TZ)).toBe(true);
  });

  it('una hora posterior a la madura NO es madura todavía', () => {
    expect(isMatureDateHour('2026091121', NOW, TZ)).toBe(false);
    expect(isMatureDateHour('2026091210', NOW, TZ)).toBe(false);
  });
});

describe('expectedMatureDateHours', () => {
  it('lista solo las horas maduras dentro del rango, nunca las inmaduras', () => {
    const hours = expectedMatureDateHours(hourlyRunDateRange(NOW, TZ), NOW, TZ);
    expect(hours[0]).toBe('2026091000');
    expect(hours.at(-1)).toBe('2026091117');
    expect(hours).not.toContain('2026091118');
    expect(hours).toHaveLength(42);
  });
});

describe('formatDateHour', () => {
  it('formatea YYYYMMDDHH en la tz dada', () => {
    expect(formatDateHour(NOW, TZ)).toBe('2026091121');
  });
});
