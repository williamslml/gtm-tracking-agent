/**
 * Cliente fetch fino hacia el proxy en app/api/backend/[...path]/route.ts.
 * Convierte los errores `{ error, message }` (forma de AppError, ver
 * src/lib/errors.ts y src/server.ts) en un ApiError legible para mostrar en
 * toasts, en vez de propagar el JSON crudo.
 */
import { isDemoModeEnabled } from './demo-mode';
import { resolveDemoRequest } from './demo-data';
import { backendFetch } from './backend-fetch';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Delay artificial chico para que el modo demo se sienta como una llamada real, no instantánea. */
function demoDelay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 200));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (isDemoModeEnabled()) {
    await demoDelay();
    try {
      return (await resolveDemoRequest(
        init?.method ?? 'GET',
        path,
        typeof init?.body === 'string' ? init.body : undefined
      )) as T;
    } catch (error) {
      throw new ApiError(error instanceof Error ? error.message : 'No disponible en el modo demo.', 'DEMO_MODE_ERROR', 501);
    }
  }

  const response = await backendFetch(`/api/backend${path}`, {
    ...init,
    // Solo si hay body: un POST/PUT sin body con content-type json puesto
    // igual hace que Fastify rechace el request como "Body cannot be empty
    // when content-type is set to 'application/json'" del lado del backend.
    headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers },
  });

  const text = await response.text();
  // Un proxy/backend caído puede responder HTML (502/504 de un gateway) en vez
  // de JSON: sin este try/catch, `JSON.parse` lanzaba un `SyntaxError` que no
  // es `ApiError`, así que `shouldRetryQuery` lo trataba como transitorio y
  // reintentaba 3 veces (~7 s) para terminar mostrando "Unexpected token '<'".
  let data: Record<string, unknown> | undefined;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  } catch {
    throw new ApiError('El servidor respondió algo inesperado. Inténtalo nuevamente.', 'INVALID_RESPONSE', response.status);
  }

  if (!response.ok) {
    const message = typeof data?.message === 'string' ? data.message : 'Ocurrió un error inesperado. Inténtalo nuevamente.';
    const code = typeof data?.error === 'string' ? data.error : 'UNKNOWN_ERROR';
    throw new ApiError(message, code, response.status);
  }

  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown, options?: { headers?: Record<string, string> }) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined, headers: options?.headers }),
  put: <T>(path: string, body?: unknown, options?: { headers?: Record<string, string> }) =>
    request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body), headers: options?.headers }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};
