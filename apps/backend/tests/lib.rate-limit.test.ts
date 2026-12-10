/**
 * checkRateLimit (src/lib/rate-limit.ts) — gap real de auditoría de
 * seguridad: /api/model-providers/:provider/available-models reenviaba
 * cualquier API key a 5 proveedores de IA sin ningún límite, usable como
 * oráculo para probar claves robadas en bulk (cualquier sesión autenticada).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { checkRateLimit } from '../src/lib/rate-limit.js';
import { AppError } from '../src/lib/errors.js';

describe('checkRateLimit', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('deja pasar hasta `max` llamadas dentro de la ventana', () => {
    const key = `test-${Math.random()}`;
    for (let i = 0; i < 5; i++) {
      expect(() => checkRateLimit(key, { max: 5, windowMs: 60_000 })).not.toThrow();
    }
  });

  it('la llamada número `max + 1` dentro de la misma ventana lanza AppError(RATE_LIMITED)', () => {
    const key = `test-${Math.random()}`;
    for (let i = 0; i < 5; i++) checkRateLimit(key, { max: 5, windowMs: 60_000 });

    expect(() => checkRateLimit(key, { max: 5, windowMs: 60_000 })).toThrow(AppError);
    try {
      checkRateLimit(key, { max: 5, windowMs: 60_000 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('RATE_LIMITED');
    }
  });

  it('cada `key` tiene su propio contador — un usuario no bloquea a otro', () => {
    const keyA = `test-a-${Math.random()}`;
    const keyB = `test-b-${Math.random()}`;
    for (let i = 0; i < 3; i++) checkRateLimit(keyA, { max: 3, windowMs: 60_000 });

    expect(() => checkRateLimit(keyA, { max: 3, windowMs: 60_000 })).toThrow(AppError);
    expect(() => checkRateLimit(keyB, { max: 3, windowMs: 60_000 })).not.toThrow();
  });

  it('al vencer la ventana, el contador se reinicia', () => {
    vi.useFakeTimers();
    const key = `test-${Math.random()}`;
    try {
      for (let i = 0; i < 3; i++) checkRateLimit(key, { max: 3, windowMs: 1000 });
      expect(() => checkRateLimit(key, { max: 3, windowMs: 1000 })).toThrow(AppError);

      vi.advanceTimersByTime(1001);

      expect(() => checkRateLimit(key, { max: 3, windowMs: 1000 })).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });
});
