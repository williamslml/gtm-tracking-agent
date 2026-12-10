/**
 * Formato de error estándar del backend. Ver ERROR_HANDLING.md.
 */

export type AppErrorCode =
  | 'GTM_API_ERROR'
  | 'GTM_QUOTA_EXCEEDED'
  | 'GTM_NOT_FOUND'
  | 'GTM_CONFLICT'
  // 403 de la API de GTM — la cuenta de Google conectada no tiene permiso
  // suficiente sobre esa cuenta/contenedor de GTM (gap real reportado por el
  // usuario: el 403 cae al genérico GTM_API_ERROR con el mensaje crudo de
  // Google, que no dice qué rol hace falta para resolverlo).
  | 'GTM_PERMISSION_DENIED'
  // Monitoreo GA4 (Fase 7) — códigos propios,
  // nunca reusar los GTM_* de arriba: son APIs de Google distintas
  // (GA4 Admin/Data API vs. Tag Manager API). Ver `wrapGa4Error` (ga4/client.ts).
  | 'GA4_API_ERROR'
  | 'GA4_QUOTA_EXCEEDED'
  | 'GA4_NOT_FOUND'
  | 'GA4_PERMISSION_DENIED'
  | 'VALIDATION_ERROR'
  | 'CONFIG_ERROR'
  // Fase 6: fallo de un proveedor externo que no es GTM (ej. Resend) — los
  // códigos GTM_* de arriba son específicos de wrapGtmError, no genéricos.
  | 'EXTERNAL_SERVICE_ERROR'
  // Sesión ausente o inválida, o sin el rol necesario (ver src/lib/session-auth.ts
  // y src/lib/authorize.ts).
  | 'UNAUTHORIZED'
  // Guardrails del chat: la respuesta del modelo
  // intentó filtrar el system prompt (marcador de fuga detectado en el stream
  // de salida) y se cortó a la fuerza con este error. Nunca es un error de
  // GTM/GA4 ni del sistema — es un corte de seguridad mid-stream.
  | 'GUARDRAIL_BLOCKED'
  // Gap real de auditoría de seguridad: endpoints que reenvían una API key de
  // terceros arbitraria (ej. /api/model-providers/:provider/available-models)
  // no tenían ningún límite — una sesión autenticada podía usarlos como
  // oráculo para probar en bulk claves robadas. Ver src/lib/rate-limit.ts.
  | 'RATE_LIMITED';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(code: AppErrorCode, message: string, options: { retryable?: boolean; cause?: unknown } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.cause = options.cause;
  }
}

/**
 * googleapis envuelve el error real de la API de Google adentro de
 * `error.response.data.error` (o, en versiones más viejas de la lib,
 * `error.errors[0]`) — el `.message` de nivel superior suele ser genérico
 * ("Bad Request", "Forbidden") y esconde la razón real (ej. "The caller does
 * not have permission" o "Request had insufficient authentication scopes").
 * Sin esto, wrapGtmError solo podía clasificar por status HTTP y el mensaje
 * final quedaba sin ninguna pista real de qué pasó — el gap encontrado acá:
 * "grantContainerPermission(...): error de la API de GTM" no le decía nada
 * a nadie, ni al usuario ni a quien lo tuviera que debuggear después.
 */
export function extractGoogleErrorMessage(error: unknown): string | undefined {
  const err = error as {
    message?: string;
    response?: { data?: { error?: { message?: string; errors?: { message?: string }[] } } };
    errors?: { message?: string }[];
  };
  return (
    err?.response?.data?.error?.message ??
    err?.response?.data?.error?.errors?.[0]?.message ??
    err?.errors?.[0]?.message ??
    err?.message
  );
}

/**
 * Clasifica un error de la API de GTM (googleapis) según su status HTTP.
 * La clasificación de reintentables (`retryable`) es la que va a consumir
 * el bucle de QA con Inngest en Fase 4 — no implementar backoff aquí todavía.
 */
export function wrapGtmError(error: unknown, context: string): AppError {
  const status = (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status;
  const detail = extractGoogleErrorMessage(error);

  if (status === 429) {
    return new AppError('GTM_QUOTA_EXCEEDED', `${context}: cuota de la API de GTM excedida`, {
      retryable: true,
      cause: error,
    });
  }
  if (status === 404) {
    return new AppError('GTM_NOT_FOUND', `${context}: recurso no encontrado en GTM`, {
      retryable: false,
      cause: error,
    });
  }
  if (status === 409) {
    return new AppError('GTM_CONFLICT', `${context}: conflicto de estado en GTM`, {
      retryable: false,
      cause: error,
    });
  }
  if (status === 403) {
    // A propósito SIN `context` ni el `detail` crudo de Google acá (a
    // diferencia de los demás códigos de abajo) — este es el único mensaje
    // pensado para mostrarse tal cual en un toast al usuario, y el prefijo
    // técnico (nombre de función interna, IDs de cuenta/service account) lo
    // hacía kilométrico (gap real reportado: "es muy largo"). El detalle
    // real de Google sigue disponible server-side vía `error.cause` para
    // quien necesite debuggear.
    return new AppError(
      'GTM_PERMISSION_DENIED',
      'No tienes permiso suficiente en esa cuenta de Google Tag Manager. Necesitas ser Admin, o tener acceso de Editor o Publish.',
      {
        retryable: false,
        cause: error,
      }
    );
  }
  return new AppError('GTM_API_ERROR', `${context}: ${detail ?? 'error de la API de GTM'}`, {
    retryable: false,
    cause: error,
  });
}
