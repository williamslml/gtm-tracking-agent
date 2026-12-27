import { describe, expect, it } from 'vitest';
import { baselineOf, evaluateEventHealth } from '../src/ga4/evaluator.js';
import { addDays, daysEndingAt, lastCompleteDay } from '../src/ga4/time.js';

describe('evaluateEventHealth', () => {
  it('mediana 0: un conteo de 0 es normal, nunca caído', () => {
    expect(evaluateEventHealth(0, { median: 0, mad: 0, n: 3 })).toEqual({ status: 'normal', anomalousRise: false });
    expect(evaluateEventHealth(5, { median: 0, mad: 0, n: 3 }).anomalousRise).toBe(true);
  });

  it('sin historial suficiente no juzga, aunque el conteo sea 0', () => {
    expect(evaluateEventHealth(0, null)).toEqual({ status: 'sin_datos', anomalousRise: false });
    expect(evaluateEventHealth(0, { median: 100, mad: 10, n: 2 })).toEqual({ status: 'sin_datos', anomalousRise: false });
    expect(baselineOf([])).toBeNull();
  });

  it.each([
    [100, 'normal'],
    [80, 'degradado'],
    [50, 'caido'],
    [0, 'caido'],
  ])('con mediana 100 y desviación 10, %i es %s', (count, status) => {
    expect(evaluateEventHealth(count, { median: 100, mad: 10, n: 3 }).status).toBe(status);
  });

  it('avisa de una subida fuera de lo habitual sin llamarla problema', () => {
    expect(evaluateEventHealth(120, { median: 100, mad: 10, n: 3 })).toEqual({ status: 'normal', anomalousRise: true });
  });

  it('un historial idéntico no convierte un cambio mínimo en caída', () => {
    expect(evaluateEventHealth(9, { median: 10, mad: 0, n: 3 }).status).toBe('normal');
    expect(evaluateEventHealth(5, { median: 10, mad: 0, n: 3 }).status).toBe('caido');
  });
});

describe('días en la zona horaria de la propiedad', () => {
  it('el mismo instante da días distintos en cada zona', () => {
    const now = new Date('2026-09-12T02:30:00Z');
    expect(lastCompleteDay(now, 'America/Lima')).toBe('2026-09-09');
    expect(lastCompleteDay(now, 'UTC')).toBe('2026-09-10');
    expect(lastCompleteDay(new Date('2026-09-12T16:00:00Z'), 'Asia/Tokyo')).toBe('2026-09-11');
  });

  it('un cambio de hora no salta ni repite días', () => {
    // Santiago adelanta la hora a medianoche del 6 de septiembre de 2026.
    expect(lastCompleteDay(new Date('2026-09-08T03:30:00Z'), 'America/Santiago')).toBe('2026-09-06');
    expect(lastCompleteDay(new Date('2026-11-03T05:30:00Z'), 'America/New_York')).toBe('2026-11-01');
    const days = daysEndingAt('2026-11-05', 10);
    expect(new Set(days).size).toBe(10);
    expect(days[0]).toBe('2026-10-27');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});
