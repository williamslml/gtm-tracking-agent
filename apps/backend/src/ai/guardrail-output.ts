/**
 * Guardrail de salida (Fase 3): detecta en el stream del modelo fugas del system prompt y las corta.
 */
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from 'ai';
import { AppError } from '../lib/errors.js';
import { guardrailLog, buildPlainLanguageGuardrailMiddleware } from './guardrail-plain-language.js';

// ---------------------------------------------------------------------------
// Capa 3 — vigilancia de la salida
// ---------------------------------------------------------------------------

/**
 * Marcadores de fuga del system prompt. Las dos primeras son las personas
 * exactas de CHAT_SYSTEM_PROMPT/MONITORING_SYSTEM_PROMPT (un modelo que
 * obedece una inyección tiende a repetirlas cuando "revela sus instrucciones");
 * las últimas cubren variantes genéricas. Cualquier cambio a esas personas en
 * chat.ts debe reflejarse acá (hay un test que lo verifica).
 */
export const SYSTEM_PROMPT_LEAK_MARKERS = [
  'Eres el asistente de un agente de automatización de Google Tag Manager.',
  'Eres el analista conversacional del tablero de Monitoreo de GA4.',
  'Reglas estrictas:',
  'system prompt',
] as const;

export function detectSystemPromptLeak(text: string): boolean {
  const normalized = text.toLowerCase();
  return SYSTEM_PROMPT_LEAK_MARKERS.some((marker) => normalized.includes(marker.toLowerCase()));
}

// Ventana móvil del texto acumulado para detectar el marcador aun si llega
// partido en varios chunks — acotada para no acumular la respuesta entera.
const LEAK_BUFFER_SIZE = 512;

/**
 * Middleware de `wrapLanguageModel` que envuelve `doStream`: acumula el texto
 * delta del modelo en una ventana móvil; si un marcador de fuga aparece, corta
 * el stream con `AppError('GUARDRAIL_BLOCKED')` (una parte 'error' a nivel
 * modelo, que `toUIMessageStream`/`onError` convierte en el mensaje visible).
 * Un fallo real del proveedor (502/timeout/sobrecarga, ver `AI_StreamProviderError`
 * del AI SDK) se convierte con el mismo mecanismo — bug real reportado por el
 * usuario: sin el try/catch de abajo, `reader.read()`/`controller.enqueue()`
 * podían tirar sin que `pull()` lo atajara, el stream HTTP cortaba de forma
 * abrupta (sin `finish` ni `error`), y el chat se quedaba mostrando
 * "Escribiendo…" para siempre en vez de un error visible. Nunca toca `doGenerate`.
 */
export function buildGuardrailOutputMiddleware(): LanguageModelMiddleware {
  return {
    wrapStream: async ({ doStream }) => {
      // Tipo de cada parte del stream del modelo (LanguageModelV4StreamPart),
      // derivado sin importar de @ai-sdk/provider (dependencia transitiva).
      type ModelStream = Awaited<ReturnType<typeof doStream>>['stream'];
      type ModelStreamPart = ModelStream extends ReadableStream<infer P> ? P : never;

      let result: Awaited<ReturnType<typeof doStream>>;
      try {
        result = await doStream();
      } catch (error) {
        // El proveedor puede fallar ANTES de que arranque el streaming (ej.
        // un 404 "Provider returned error" de OpenRouter/Nvidia) — distinto
        // del caso de más abajo (falla A MITAD del streaming, dentro de
        // `pull()`). Sin este catch, el reject de `doStream()` escapaba de
        // `wrapStream()` entero sin convertirse en una parte 'error': mismo
        // síntoma, el chat se quedaba colgado en "Escribiendo…" y el
        // navegador terminaba con un TypeError críptico en vez de un error
        // real. Bug real reportado por el usuario.
        const log = guardrailLog();
        log.error({ event: 'output.provider_error', err: error }, 'Error del proveedor de IA al iniciar el streaming');
        const errorStream = new ReadableStream<ModelStreamPart>({
          start(controller) {
            controller.enqueue({
              type: 'error',
              error: new AppError(
                'EXTERNAL_SERVICE_ERROR',
                'El proveedor de IA no está disponible en este momento. Inténtalo nuevamente en unos segundos.',
                { retryable: true, cause: error }
              ),
            } as ModelStreamPart);
            controller.close();
          },
        });
        return { stream: errorStream };
      }

      const source = result.stream;
      const reader = source.getReader();
      const log = guardrailLog();
      let buffer = '';
      let interrupted = false;

      const transformed = new ReadableStream<ModelStreamPart>({

        async pull(controller) {
          if (interrupted) return;
          try {
            const { done, value } = await reader.read();
            if (done || value === undefined) {
              controller.close();
              return;
            }
            if (value.type === 'text-delta') {
              const raw = value as { delta?: unknown; textDelta?: unknown };
              const delta = typeof raw.delta === 'string' ? raw.delta : typeof raw.textDelta === 'string' ? raw.textDelta : '';
              if (delta) {
                // Se revisa ANTES de recortar: la capa de lenguaje simple (más
                // adentro) entrega bloques enteros, y un marcador al inicio de un
                // bloque largo quedaba fuera de la ventana.
                const seen = buffer + delta;
                buffer = seen.slice(-LEAK_BUFFER_SIZE);
                if (detectSystemPromptLeak(seen)) {
                  interrupted = true;
                  log.warn(
                    { event: 'output.leak', context: buffer.slice(0, 100) },
                    'El modelo intentó filtrar el system prompt; se cortó la respuesta'
                  );
                  reader.cancel().catch(() => {});
                  controller.enqueue({ type: 'error', error: new AppError('GUARDRAIL_BLOCKED', 'El asistente no puede compartir sus instrucciones internas.') });
                  controller.close();
                  return;
                }
              }
            }
            if (value.type === 'error') {
              // El proveedor señala su propio fallo (502/sobrecarga/timeout)
              // como una PARTE normal del stream (`{type:'error', error:<crudo>}`),
              // no como un reject de `reader.read()` — el try/catch de arriba
              // no alcanza a este caso. Bug real reportado por el usuario:
              // reenviar este valor tal cual (`controller.enqueue(value)`) lo
              // dejaba pasar hacia el normalizador de errores propio del AI
              // SDK más abajo en el pipeline, que en esta combinación con
              // `wrapLanguageModel` termina en un throw que nunca se convierte
              // en una parte 'error' limpia — el stream HTTP cortaba de golpe
              // y el navegador terminaba con un TypeError críptico
              // ("Cannot read properties of undefined (reading 'startsWith')")
              // en vez de ver el mensaje de acá. Se convierte ACÁ, antes de
              // reenviar nada, para no depender de ese camino.
              interrupted = true;
              const raw = value as { error?: unknown };
              log.error({ event: 'output.provider_error', err: raw.error }, 'Error del proveedor de IA durante el streaming');
              reader.cancel().catch(() => {});
              controller.enqueue({
                type: 'error',
                error: new AppError(
                  'EXTERNAL_SERVICE_ERROR',
                  'El proveedor de IA no está disponible en este momento. Inténtalo nuevamente en unos segundos.',
                  { retryable: true, cause: raw.error }
                ),
              });
              controller.close();
              return;
            }
            controller.enqueue(value);
          } catch (error) {
            // `reader.read()` puede rechazar directo, o `controller.enqueue(value)`
            // puede tirar de forma sincrónica cuando hay un lector encadenado
            // más abajo (el propio normalizador de errores del AI SDK) — en
            // los dos casos, sin este catch la excepción escapaba de `pull()`
            // sin convertirse en una parte 'error', ver el comentario de la
            // función. Nunca se re-lanza: se convierte en el mismo mecanismo
            // que el corte por fuga de arriba.
            interrupted = true;
            log.error({ event: 'output.provider_error', err: error }, 'Error del proveedor de IA durante el streaming');
            reader.cancel().catch(() => {});
            controller.enqueue({
              type: 'error',
              error: new AppError(
                'EXTERNAL_SERVICE_ERROR',
                'El proveedor de IA no está disponible en este momento. Inténtalo nuevamente en unos segundos.',
                { retryable: true, cause: error }
              ),
            });
            controller.close();
          }
        },
        cancel() {
          interrupted = true;
          reader.cancel().catch(() => {});
        },
      });

      return { ...result, stream: transformed };
    },
  };
}

/**
 * Envuelve el modelo REAL (objeto) de `getModelForUser` con los middlewares de
 * salida — capa 3 (fuga del system prompt/errores del proveedor) y capa 4
 * (garantía de lenguaje simple). El primer middleware es el más externo: la
 * capa 3 recibe lo que la capa 4 ya dejó pasar, en bloques completos, y revisa
 * cada bloque entero antes de reenviarlo.
 * Los tests inyectan `model: 'fake-model'` (string) y pasan por aquí sin
 * envolverse.
 */
export function guardModelOutput(model: LanguageModel): LanguageModel {
  // `LanguageModel` en ai@7 incluye referencias con string (`GlobalProviderModelId`);
  // acá SOLO llega un modelo real (chat.ts ya filtró con `typeof model === 'object'`),
  // así que el cast es seguro — al string jamás se lo envuelve.
  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]['model'],
    middleware: [buildGuardrailOutputMiddleware(), buildPlainLanguageGuardrailMiddleware()],
  });
}
