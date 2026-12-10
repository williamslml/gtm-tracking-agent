/**
 * Errores propios del uso del plan de ChatGPT. Llegan al rechazar la solicitud o
 * a mitad de la respuesta (`response.failed`), según la documentación de OpenAI.
 */
const MESSAGES: Array<[code: string, message: string]> = [
  [
    'subscription_sharing_usage_limit_exceeded',
    'Llegaste al límite de tu plan de ChatGPT. Con Plus, el límite de cinco horas se comparte entre todas las aplicaciones conectadas. Espera a que se renueve o elige otro modelo en Ajustes.',
  ],
  [
    'subscription_sharing_usage_unavailable',
    'ChatGPT no permite usar tu plan en esta aplicación en este momento. Revisa las aplicaciones conectadas en ChatGPT o usa una API key en Ajustes.',
  ],
];

/** Reúne lo legible de un error, que puede ser una excepción o un objeto del flujo. */
function textOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const value = error as { message?: unknown; responseBody?: unknown };
  let serialized = '';
  try {
    serialized = JSON.stringify(error);
  } catch {
    // Un error con referencias circulares se evalúa solo por su mensaje.
  }
  return [value.message, value.responseBody, serialized].filter((part) => typeof part === 'string').join(' ');
}

export function chatGptErrorMessage(error: unknown): string | null {
  const text = textOf(error);
  return MESSAGES.find(([code]) => text.includes(code))?.[1] ?? null;
}
