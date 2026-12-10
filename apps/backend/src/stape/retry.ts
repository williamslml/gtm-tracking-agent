/**
 * Espera y reintento ante errores de cuota de Google a través de Stape
 * (docs/ERROR_HANDLING.md, «Cuota de GTM»).
 *
 * Reintento exponencial con jitter, respetando `Retry-After` si Stape lo informa,
 * con tope de intentos y de tiempo total. Solo se reintenta lo que se puede repetir
 * sin riesgo: ver `isRetrySafe`.
 */
import { AppError } from '../lib/errors.js';
import type { StapeServer } from './servers.js';

export interface RetryPolicy {
  /** Intentos en total, el primero incluido. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Tiempo máximo acumulado esperando; si el siguiente retraso lo supera, se rinde. */
  maxTotalWaitMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 2_000,
  maxDelayMs: 30_000,
  maxTotalWaitMs: 60_000,
};

/** Error de cuota con la espera que pidió Google, si la dio. */
export class QuotaError extends AppError {
  readonly retryAfterMs: number | null;

  constructor(code: 'GTM_QUOTA_EXCEEDED' | 'GA4_QUOTA_EXCEEDED', message: string, cause: string, retryAfterMs: number | null) {
    super(code, message, { retryable: true, cause });
    this.name = 'QuotaError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** Lee «Retry-After: 12» (segundos) o una fecha HTTP en el texto del error. Máximo 5 minutos. */
export function parseRetryAfter(text: string, now = Date.now()): number | null {
  const match = /retry[-_ ]?after\W{0,3}(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?)?/i.exec(text);
  if (match) {
    const value = Number(match[1]);
    const unit = (match[2] ?? 's').toLowerCase();
    const ms = unit.startsWith('m') ? value : value * 1000;
    return Math.min(Math.max(0, Math.round(ms)), 300_000);
  }
  const date = /retry[-_ ]?after\W{0,3}([A-Z][a-z]{2},\s[^"\n]+GMT)/i.exec(text);
  if (date) {
    const at = Date.parse(date[1]);
    if (Number.isFinite(at)) return Math.min(Math.max(0, at - now), 300_000);
  }
  return null;
}

/**
 * Espera antes del intento siguiente (`attempt` = intentos ya hechos, desde 1).
 * Sin `Retry-After`: exponencial entre el 50 % y el 100 % del valor (jitter).
 * Con `Retry-After`: nunca menos de lo que pidió Google, más hasta 10 % de jitter.
 */
export function backoffDelay(attempt: number, retryAfterMs: number | null, policy: RetryPolicy, random: () => number): number {
  if (retryAfterMs !== null) return Math.round(retryAfterMs * (1 + 0.1 * random()));
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.round(exponential * (0.5 + 0.5 * random()));
}

const READ_ACTIONS: ReadonlySet<string> = new Set(['get', 'list', 'live', 'latest', 'lookup', 'snippet', 'getStatus']);

/**
 * Escrituras que dan el mismo resultado si se repiten. Un error de cuota significa
 * que Google rechazó la petición antes de ejecutarla, pero igual solo se reintenta
 * lo que es seguro aunque la primera sí se hubiera aplicado:
 * - `update`: reemplaza con la huella actual; si la primera se aplicó, la repetición
 *   falla por conflicto en vez de duplicar.
 * - `moveEntitiesToFolder`, `sync` y `quickPreview`: repetir deja el mismo estado.
 * Nunca se reintentan `create`, `remove`, `createVersion`, `publish`, `importFromGallery`,
 * `resolveConflict` ni ninguna acción desconocida: podrían duplicar o repetir un efecto.
 */
const IDEMPOTENT_WRITES: ReadonlySet<string> = new Set(['update', 'moveEntitiesToFolder', 'sync', 'quickPreview']);

export function isRetrySafe(_server: StapeServer, args: Record<string, unknown>): boolean {
  const action = args.action;
  // Herramientas sin `action` (lecturas de Analytics, estado de la conexión) solo leen.
  if (action === undefined) return true;
  return typeof action === 'string' && (READ_ACTIONS.has(action) || IDEMPOTENT_WRITES.has(action));
}

export function isReadOnly(args: Record<string, unknown>): boolean {
  return args.action === undefined || (typeof args.action === 'string' && READ_ACTIONS.has(args.action));
}

/** Mensaje final cuando se agotan los reintentos o la escritura no se puede repetir. */
export function quotaGiveUpError(server: StapeServer, error: AppError, retried: boolean): AppError {
  const product = server === 'gtm' ? 'Tag Manager' : 'Analytics';
  const message = retried
    ? `Google limitó las consultas a ${product} y, aun esperando y reintentando, no se pudo completar. Espera un minuto e inténtalo nuevamente.`
    : `Google limitó las consultas a ${product}. Este cambio no se repite solo para no duplicarlo: espera un minuto y vuelve a intentarlo.`;
  return new AppError(error.code, message, { retryable: true, cause: error.cause });
}
