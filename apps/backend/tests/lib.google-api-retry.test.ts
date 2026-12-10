import { describe, expect, it } from 'vitest';
import { GOOGLE_API_RETRYABLE_STATUS_RANGES, googleApiRetryOptions } from '../src/lib/google-api-retry.js';

function includesStatus(status: number): boolean {
  return GOOGLE_API_RETRYABLE_STATUS_RANGES.some(([min, max]) => status >= min && status <= max);
}

describe('googleApiRetryOptions', () => {
  it('no reintenta 429 de inmediato, pero conserva timeouts y 5xx transitorios', () => {
    expect(includesStatus(429)).toBe(false);
    expect(includesStatus(408)).toBe(true);
    expect(includesStatus(500)).toBe(true);
    expect(includesStatus(599)).toBe(true);
  });

  it('devuelve una configuración nueva para que un request no contamine al siguiente', () => {
    const first = googleApiRetryOptions();
    const second = googleApiRetryOptions();

    expect(first).not.toBe(second);
    expect(first.retryConfig.statusCodesToRetry).not.toBe(second.retryConfig.statusCodesToRetry);
  });
});
