/**
 * Estado de una palabra de los eventos publicados (catalog/validation/status.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  CORRECTION_TTL_MS,
  isCorrectionOpen,
  needsPostCorrectionValidation,
  resolveEventStatus,
  statusFromMonitoring,
  type EventStatusInput,
} from '../src/catalog/validation/status.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00Z');
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);

function input(overrides: Partial<EventStatusInput> = {}): EventStatusInput {
  return {
    publishedAt: at(100),
    correctionStartedAt: null,
    correctionPublished: false,
    lastOutcome: null,
    lastValidatedAt: null,
    ga4Status: null,
    ga4DropDetectedAt: null,
    now: NOW,
    ...overrides,
  };
}

describe('statusFromMonitoring', () => {
  it('alinea los estados internos del Monitoreo con las cinco palabras', () => {
    expect(statusFromMonitoring('normal')).toBe('activo');
    expect(statusFromMonitoring('degradado')).toBe('degradado');
    expect(statusFromMonitoring('caido')).toBe('fallido');
    expect(statusFromMonitoring('sin_datos')).toBe('inactivo');
    expect(statusFromMonitoring(null)).toBe('inactivo');
  });
});

describe('resolveEventStatus', () => {
  it('sin validación ni datos de GA4 → inactivo', () => {
    expect(resolveEventStatus(input())).toEqual({ status: 'inactivo', possibleFalseAlarm: false });
  });

  it('la última validación pasó → activo', () => {
    expect(resolveEventStatus(input({ lastOutcome: 'passed', lastValidatedAt: at(1) })).status).toBe('activo');
  });

  it('la última validación falló → fallido, aunque GA4 diga normal', () => {
    expect(resolveEventStatus(input({ lastOutcome: 'failed', lastValidatedAt: at(1), ga4Status: 'normal' })).status).toBe('fallido');
  });

  it('sin validación, manda el Monitoreo', () => {
    expect(resolveEventStatus(input({ ga4Status: 'normal' })).status).toBe('activo');
    expect(resolveEventStatus(input({ ga4Status: 'degradado', ga4DropDetectedAt: at(1) })).status).toBe('degradado');
    expect(resolveEventStatus(input({ ga4Status: 'caido', ga4DropDetectedAt: at(1) })).status).toBe('fallido');
  });

  it('una caída en GA4 posterior a la última validación que pasó manda sobre la validación', () => {
    const result = resolveEventStatus(
      input({ lastOutcome: 'passed', lastValidatedAt: at(10), ga4Status: 'degradado', ga4DropDetectedAt: at(2) })
    );
    expect(result).toEqual({ status: 'degradado', possibleFalseAlarm: false });
  });

  it('si la validación pasó DESPUÉS de la caída en GA4 → activo, marcado como posible falsa alarma', () => {
    const result = resolveEventStatus(
      input({ lastOutcome: 'passed', lastValidatedAt: at(1), ga4Status: 'caido', ga4DropDetectedAt: at(2) })
    );
    expect(result).toEqual({ status: 'activo', possibleFalseAlarm: true });
  });

  it('una corrección abierta muestra «pendiente» por encima de un fallo', () => {
    const result = resolveEventStatus(
      input({ lastOutcome: 'failed', lastValidatedAt: at(5), correctionStartedAt: at(1) })
    );
    expect(result.status).toBe('pendiente');
  });

  it('la corrección vence a los 14 días y vuelve a mandar la última validación', () => {
    const started = new Date(NOW.getTime() - CORRECTION_TTL_MS - HOUR);
    const result = resolveEventStatus(input({ lastOutcome: 'failed', lastValidatedAt: at(400), correctionStartedAt: started }));
    expect(result.status).toBe('fallido');
  });

  it('publicada la corrección, sigue «pendiente» hasta validarla en el sitio', () => {
    const base = {
      correctionStartedAt: at(5),
      correctionPublished: true,
      publishedAt: at(2),
      lastOutcome: 'failed' as const,
      lastValidatedAt: at(6),
    };
    expect(resolveEventStatus(input(base)).status).toBe('pendiente');
    expect(resolveEventStatus(input({ ...base, lastOutcome: 'passed', lastValidatedAt: at(1) })).status).toBe('activo');
    expect(resolveEventStatus(input({ ...base, lastOutcome: 'failed', lastValidatedAt: at(1) })).status).toBe('fallido');
  });

  it('otra publicación de la propiedad (sin cambiar este evento) no cierra el «pendiente»', () => {
    // La fecha de publicación avanzó y hasta hubo una validación después, pero
    // la etiqueta y el activador siguen iguales: la corrección no se publicó.
    const result = resolveEventStatus(
      input({ correctionStartedAt: at(5), correctionPublished: false, publishedAt: at(2), lastOutcome: 'failed', lastValidatedAt: at(1) })
    );
    expect(result.status).toBe('pendiente');
  });
});

describe('isCorrectionOpen / needsPostCorrectionValidation', () => {
  it('sin corrección no hay nada abierto', () => {
    expect(isCorrectionOpen({ publishedAt: at(1), correctionStartedAt: null, correctionPublished: false, lastValidatedAt: null, now: NOW })).toBe(false);
    expect(
      needsPostCorrectionValidation({ publishedAt: at(1), correctionStartedAt: null, correctionPublished: false, lastAttemptAt: null, now: NOW })
    ).toBe(false);
  });

  it('la validación posterior a la publicación de la corrección se pide una sola vez', () => {
    const base = { publishedAt: at(2), correctionStartedAt: at(5), correctionPublished: true, now: NOW };
    expect(needsPostCorrectionValidation({ ...base, lastAttemptAt: at(3) })).toBe(true);
    expect(needsPostCorrectionValidation({ ...base, lastAttemptAt: at(1) })).toBe(false);
  });

  it('una corrección todavía sin publicar no pide validación anticipada', () => {
    expect(
      needsPostCorrectionValidation({ publishedAt: at(1), correctionStartedAt: at(5), correctionPublished: false, lastAttemptAt: null, now: NOW })
    ).toBe(false);
  });
});
