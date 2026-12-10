import { describe, expect, it } from 'vitest';
import { httpStatusForAppError } from '../src/lib/http-error-status.js';

describe('httpStatusForAppError', () => {
  it('expone las cuotas de GTM/GA4 como 429 para que el cliente no las reintente como 502', () => {
    expect(httpStatusForAppError('GTM_QUOTA_EXCEEDED')).toBe(429);
    expect(httpStatusForAppError('GA4_QUOTA_EXCEEDED')).toBe(429);
    expect(httpStatusForAppError('RATE_LIMITED')).toBe(429);
  });

  it('conserva los estados semánticos de recursos, permisos y conflictos', () => {
    expect(httpStatusForAppError('GTM_NOT_FOUND')).toBe(404);
    expect(httpStatusForAppError('GA4_NOT_FOUND')).toBe(404);
    expect(httpStatusForAppError('GTM_PERMISSION_DENIED')).toBe(403);
    expect(httpStatusForAppError('GA4_PERMISSION_DENIED')).toBe(403);
    expect(httpStatusForAppError('GTM_CONFLICT')).toBe(409);
  });

  it('mantiene 502 para fallos reales de integraciones externas', () => {
    expect(httpStatusForAppError('GTM_API_ERROR')).toBe(502);
    expect(httpStatusForAppError('GA4_API_ERROR')).toBe(502);
    expect(httpStatusForAppError('EXTERNAL_SERVICE_ERROR')).toBe(502);
  });
});
