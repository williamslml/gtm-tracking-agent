/**
 * Decide si una publicación fallida dejó a GTM claramente sin cambios, para no
 * desperdiciar la aprobación humana. Falla cerrado: ante cualquier duda (red
 * cortada, timeout, 5xx) se considera que PUDO haber publicado.
 */
import { AppError } from '../lib/errors.js';

interface HttpLikeError {
  status?: unknown;
  code?: unknown;
  response?: { status?: unknown };
}

function httpStatusOf(error: unknown): number | undefined {
  const source = (error instanceof AppError ? error.cause : error) as HttpLikeError | undefined;
  for (const candidate of [source?.response?.status, source?.status, source?.code]) {
    const status = Number(candidate);
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
  }
  return undefined;
}

/** Solo un rechazo 4xx explícito (salvo 408) garantiza que GTM no publicó. */
export function isClearlyNotPublished(error: unknown): boolean {
  const status = httpStatusOf(error);
  return status !== undefined && status >= 400 && status < 500 && status !== 408;
}
