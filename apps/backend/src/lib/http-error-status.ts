import type { AppErrorCode } from './errors.js';

/** Traduce los códigos de dominio a HTTP sin convertir errores accionables en 502 reintentables. */
export function httpStatusForAppError(code: AppErrorCode): number {
  switch (code) {
    case 'UNAUTHORIZED':
      return 401;
    case 'VALIDATION_ERROR':
      return 400;
    case 'GTM_NOT_FOUND':
    case 'GA4_NOT_FOUND':
      return 404;
    case 'GTM_PERMISSION_DENIED':
    case 'GA4_PERMISSION_DENIED':
      return 403;
    case 'GTM_CONFLICT':
      return 409;
    case 'RATE_LIMITED':
    case 'GTM_QUOTA_EXCEEDED':
    case 'GA4_QUOTA_EXCEEDED':
      return 429;
    case 'CONFIG_ERROR':
      return 500;
    default:
      return 502;
  }
}
