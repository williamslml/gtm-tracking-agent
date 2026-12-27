/**
 * Errores que se muestran a la persona: qué pasó y qué hacer.
 */

export type AppErrorCode =
  | 'GTM_API_ERROR'
  | 'GTM_QUOTA_EXCEEDED'
  | 'GTM_NOT_FOUND'
  | 'GTM_CONFLICT'
  // 403 de la API de GTM: la cuenta de Google conectada no tiene permiso suficiente sobre esa cuenta o
  // contenedor.
  | 'GTM_PERMISSION_DENIED'
  // GA4 tiene códigos propios: es una API de Google distinta de Tag Manager.
  | 'GA4_API_ERROR'
  | 'GA4_QUOTA_EXCEEDED'
  | 'GA4_NOT_FOUND'
  | 'GA4_PERMISSION_DENIED'
  | 'VALIDATION_ERROR'
  // Otra sesión tiene el turno de la propiedad o del archivo.
  | 'BUSY'
  | 'CREDENTIALS_UNREADABLE'
  | 'CONFIG_ERROR'
  // Fallo de un proveedor externo que no es GTM: los códigos GTM_* son específicos de wrapGtmError.
  | 'EXTERNAL_SERVICE_ERROR';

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
 * Sin esto, wrapGtmError solo podría clasificar por status HTTP y el mensaje
 * final no diría qué pasó.
 */
function extractGoogleErrorMessage(error: unknown): string | undefined {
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
 * Clasifica un error de la API de GTM (googleapis) según su status HTTP. `retryable` dice si se puede
 * reintentar.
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
    // A propósito SIN `context` ni el `detail` de Google: este mensaje se muestra tal cual a la persona, y el
    // nombre de la función y los IDs lo harían ilegible. El detalle real sigue en `error.cause`.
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
