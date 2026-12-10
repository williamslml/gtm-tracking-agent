/**
 * Política común para clientes REST de Google.
 *
 * `googleapis` reintenta 429 tres veces por defecto. Para cuotas por minuto
 * eso empeora el problema: los reintentos inmediatos también consumen cuota
 * y, cuando la llamada viene de la UI, React Query puede volver a repetir el
 * request completo. Conservamos los reintentos automáticos para timeouts y
 * fallos 5xx, pero un 429 vuelve de inmediato a la capa que sabe cuándo
 * reprogramar (Inngest/p-retry) o mostrar el error al usuario.
 */
export const GOOGLE_API_RETRYABLE_STATUS_RANGES = [
  [408, 408],
  [500, 599],
] as const;

export function googleApiRetryOptions() {
  return {
    retry: true,
    retryConfig: {
      retry: 3,
      statusCodesToRetry: GOOGLE_API_RETRYABLE_STATUS_RANGES.map(([min, max]) => [min, max]),
    },
  };
}
