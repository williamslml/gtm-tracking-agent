import { describe, it, expect } from 'vitest';
import { parametersSummary, formatDate } from './catalog-format';

describe('parametersSummary', () => {
  it('devuelve un guión cuando no hay parámetros', () => {
    expect(parametersSummary([])).toBe('—');
  });

  it('resume nombre y tipo de cada parámetro, separados por coma', () => {
    const result = parametersSummary([
      { name: 'form_id', source: 'dataLayer', type: 'string' },
      { name: 'value', source: 'dataLayer', type: 'number' },
    ]);
    expect(result).toBe('form_id (string), value (number)');
  });
});

describe('formatDate', () => {
  it('formatea una fecha ISO a un string legible', () => {
    const result = formatDate('2026-03-15T10:00:00.000Z');
    expect(result).toMatch(/2026/);
    expect(typeof result).toBe('string');
  });
});
