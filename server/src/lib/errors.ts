/**
 * Errores que se muestran a la persona: qué pasó y qué hacer.
 */
import { redactSecrets } from './redact.js';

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
  /** Dónde pasó, para el registro. No se muestra. */
  readonly context?: string;

  constructor(
    code: AppErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown; context?: string } = {}
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.cause = options.cause;
    if (options.context) this.context = options.context;
  }
}

/**
 * googleapis envuelve el error real de la API de Google adentro de
 * `error.response.data.error` (o, en versiones más viejas de la lib,
 * `error.errors[0]`) — el `.message` de nivel superior suele ser genérico
 * ("Bad Request", "Forbidden") y esconde la razón real (ej. "The caller does
 * not have permission" o "Request had insufficient authentication scopes").
 * Sin esto, el mensaje final no diría qué pasó.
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

const MAX_DETAIL = 200;

/** Lo que respondió Google, sin credenciales y corto. */
function shownDetail(error: unknown): string {
  const detail = redactSecrets(extractGoogleErrorMessage(error) ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL)}…` : detail;
}

/**
 * Clasifica un error de la API de GTM según su status HTTP. `retryable` dice si se puede reintentar. El
 * mensaje se muestra tal cual a la persona: `context`, con la función y sus IDs, queda para el registro.
 */
export function wrapGtmError(error: unknown, context: string): AppError {
  // Ya dice qué pasó y qué hacer, como volver a conectar: envolverlo escondería la salida.
  if (error instanceof AppError) return error;
  const status = (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status;
  const options = { cause: error, context };

  if (status === 429) {
    return new AppError(
      'GTM_QUOTA_EXCEEDED',
      'Google limitó las consultas a Tag Manager. Espera un minuto e inténtalo nuevamente.',
      { ...options, retryable: true }
    );
  }
  if (status === 404) {
    return new AppError(
      'GTM_NOT_FOUND',
      'Ese elemento ya no está en Tag Manager, o tu cuenta de Google no llega a él. Vuelve a listar los elementos y elige de nuevo.',
      options
    );
  }
  if (status === 409) {
    return new AppError(
      'GTM_CONFLICT',
      'Ese elemento cambió en Tag Manager mientras trabajábamos. Vuelve a leerlo e inténtalo nuevamente.',
      options
    );
  }
  if (status === 403) {
    return new AppError(
      'GTM_PERMISSION_DENIED',
      'No tienes permiso suficiente en esa cuenta de Google Tag Manager. Necesitas ser Admin, o tener acceso de Editor o Publish.',
      options
    );
  }
  const detail = shownDetail(error);
  return new AppError(
    'GTM_API_ERROR',
    detail
      ? `Tag Manager no completó la operación. Respondió: «${detail}». Corrige lo que indica o inténtalo nuevamente.`
      : 'Tag Manager no completó la operación. Inténtalo nuevamente en un momento.',
    options
  );
}
