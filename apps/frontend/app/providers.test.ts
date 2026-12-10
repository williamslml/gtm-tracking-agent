import { describe, it, expect } from 'vitest';
import { shouldRetryQuery } from './providers';
import { ApiError } from '../lib/api-client';

/**
 * Bug real de auditoría (2026-09-15): sin este filtro, el QueryClient
 * reintentaba 3 veces (backoff ~1s/2s/4s) hasta con un 4xx del backend, que
 * nunca puede tener éxito en un reintento — pantallas como Pendientes
 * quedaban con el skeleton de carga ~7s antes de mostrar el error real.
 */
describe('shouldRetryQuery', () => {
  it('nunca reintenta un ApiError 4xx (error del pedido, no transitorio)', () => {
    expect(shouldRetryQuery(0, new ApiError('no encontrado', 'NOT_FOUND', 404))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError('inválido', 'VALIDATION_ERROR', 400))).toBe(false);
    expect(shouldRetryQuery(2, new ApiError('sin permiso', 'FORBIDDEN', 403))).toBe(false);
  });

  it('nunca reintenta cuotas agotadas aunque un proxy las entregue como 5xx', () => {
    expect(shouldRetryQuery(0, new ApiError('cuota GTM', 'GTM_QUOTA_EXCEEDED', 502))).toBe(false);
    expect(shouldRetryQuery(0, new ApiError('cuota GA4', 'GA4_QUOTA_EXCEEDED', 503))).toBe(false);
  });

  it('nunca reintenta un error del sandbox: su respuesta no cambia', () => {
    expect(shouldRetryQuery(0, new ApiError('No disponible en el modo demo', 'DEMO_MODE_ERROR', 501))).toBe(false);
  });

  it('reintenta hasta 3 veces un ApiError 5xx (posible falla transitoria del servidor)', () => {
    const error = new ApiError('error interno', 'INTERNAL_ERROR', 500);
    expect(shouldRetryQuery(0, error)).toBe(true);
    expect(shouldRetryQuery(2, error)).toBe(true);
    expect(shouldRetryQuery(3, error)).toBe(false);
  });

  it('reintenta hasta 3 veces un error que no es ApiError (ej. fallo de red)', () => {
    const error = new TypeError('Failed to fetch');
    expect(shouldRetryQuery(0, error)).toBe(true);
    expect(shouldRetryQuery(3, error)).toBe(false);
  });
});
