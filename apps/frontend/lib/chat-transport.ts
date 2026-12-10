/**
 * Transporte de `useChat` (streaming real del chat, ver ARCHITECTURE.md) —
 * habla con `/api/backend/users/:userId/chat` (mismo proxy que usa
 * `api-client.ts` para el resto de la API) en vez del endpoint default de
 * `useChat`. En modo demo (`isDemoModeEnabled()`) arma un stream sintético
 * de una sola respuesta a partir de `resolveDemoRequest` en vez de pegarle
 * al proxy — así el sandbox sigue funcionando sin backend real, mismo
 * criterio que ya usa `api-client.ts` para el resto de las rutas.
 */
import { parseJsonEventStream, uiMessageChunkSchema, type ChatTransport, type UIMessage, type UIMessageChunk } from 'ai';
import { isDemoModeEnabled } from './demo-mode';
import { resolveDemoRequest } from './demo-data';
import { backendFetch } from './backend-fetch';

/**
 * Metadata propia del mensaje — `hidden` es lo que usa chat-panel.tsx para
 * mandar la continuación automática tras un pick sin renderizarla.
 * `selectedEventId` es el id del evento de Knowledge elegido en el
 * formulario guiado del primer mensaje (`chat-first-message-form.tsx`) —
 * viaja como dato estructurado, nunca embebido en el texto, para que el
 * backend pueda acotar el catálogo de Knowledge que manda al modelo sin
 * tener que interpretar el mensaje (ver `buildSystemPrompt` en
 * `apps/backend/src/ai/chat.ts`). `sentAt` (epoch ms) es la hora de envío
 * mostrada bajo cada burbuja (pedido explícito) — para mensajes de usuario
 * la pone el propio cliente al llamar `sendMessage` (el momento real de
 * envío); para mensajes del asistente la pone el backend vía el callback
 * `messageMetadata` de `toUIMessageStream` (`apps/backend/src/ai/chat.ts`),
 * nunca el cliente, porque ahí el momento real es cuando el modelo empieza a
 * responder, no cuando el navegador recibe el primer chunk.
 */
export type ChatUIMessage = UIMessage<{
  hidden?: boolean;
  selectedEventId?: string;
  sentAt?: number;
  /** Hora de cada paso de la tarjeta de proceso, por llamada a herramienta. */
  stepTimes?: Record<string, number>;
}>;

/**
 * Ventana de historial que se REENVÍA por turno (pedido explícito, 2026-09-15:
 * el contexto no puede crecer sin tope). El chat completo sigue visible en
 * pantalla y en localStorage; al modelo le llegan solo las últimas
 * `CHAT_HISTORY_WINDOW` mensajes. El backend refuerza el mismo límite con un
 * `.max(50)` en ai/routes.ts.
 */
export const CHAT_HISTORY_WINDOW = 40;

/** Últimas `CHAT_HISTORY_WINDOW` entradas del historial, en orden. Exportado como función pura para testear el trim sin fetch. */
export function trimChatHistory<T>(messages: readonly T[]): T[] {
  return messages.length > CHAT_HISTORY_WINDOW ? messages.slice(-CHAT_HISTORY_WINDOW) : [...messages];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Arma un stream de UIMessageChunk de una sola respuesta a partir de la respuesta canned del modo demo (`{text, toolCalls, toolResults}`). Exportado para que el widget de Monitoreo pueda responder en local exactamente igual que el chat principal (GAP-2 del plan). */
export function demoResponseToStream(response: unknown): ReadableStream<UIMessageChunk> {
  const text = isRecord(response) && typeof response.text === 'string' ? response.text : '';
  // Herramientas de ejemplo del sandbox, para ver la tarjeta de proceso sin IA.
  const calls = isRecord(response) && Array.isArray(response.toolCalls) ? response.toolCalls.filter(isRecord) : [];
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      // Mismo criterio que el backend real (messageMetadata de toUIMessageStream,
      // apps/backend/src/ai/chat.ts): la hora de envío del mensaje del
      // asistente viaja en el chunk `start`, para que el sandbox también
      // muestre la hora bajo la burbuja (paridad 1:1, ver lib/demo-data.ts).
      controller.enqueue({ type: 'start', messageMetadata: { sentAt: Date.now() } });
      calls.forEach((call, index) => {
        const toolCallId = `demo-${Date.now()}-${index}`;
        const toolName = String(call.toolName);
        controller.enqueue({ type: 'tool-input-available', toolCallId, toolName, input: call.input ?? {}, dynamic: true });
        controller.enqueue({ type: 'tool-output-available', toolCallId, output: { ok: true }, dynamic: true });
        controller.enqueue({ type: 'message-metadata', messageMetadata: { stepTimes: { [toolCallId]: Date.now() } } });
      });
      controller.enqueue({ type: 'text-start', id: 'demo' });
      controller.enqueue({ type: 'text-delta', id: 'demo', delta: text });
      controller.enqueue({ type: 'text-end', id: 'demo' });
      controller.enqueue({ type: 'finish' });
      controller.close();
    },
  });
}

/** Mismo parseo de error que `api-client.ts` (`{error, message}`, forma de AppError) — acá no se puede reusar `request()` porque necesita el stream crudo del body, no un JSON ya resuelto. */
async function friendlyErrorMessage(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (isRecord(data) && typeof data.message === 'string') return data.message;
  } catch {
    // el body de error no era JSON — se usa el mensaje genérico de abajo.
  }
  return 'No se pudo enviar el mensaje.';
}

export function createChatTransport(getUserId: () => string, getActivePropertyAliases: () => string[]): ChatTransport<ChatUIMessage> {
  return {
    async sendMessages({ messages, abortSignal }) {
      const userId = getUserId();
      const activePropertyAliases = getActivePropertyAliases();
      const trimmedMessages = trimChatHistory(messages);

      if (isDemoModeEnabled()) {
        const response = await resolveDemoRequest(
          'POST',
          `/users/${userId}/chat`,
          JSON.stringify({ messages: trimmedMessages, activePropertyAliases })
        );
        return demoResponseToStream(response);
      }

      const response = await backendFetch(`/api/backend/users/${userId}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: trimmedMessages, activePropertyAliases }),
        signal: abortSignal,
      });

      if (!response.ok || !response.body) {
        throw new Error(await friendlyErrorMessage(response));
      }

      // Bug real encontrado y confirmado (2026-09-16, reportado por el
      // usuario: cada mensaje real —nunca en modo demo, que arma sus propios
      // UIMessageChunk ya parseados, ni en los tests, que mockean el
      // transporte— terminaba en "Cannot read properties of undefined
      // (reading 'startsWith')" y el chat se quedaba en "Escribiendo…" para
      // siempre, sin importar el contenido del mensaje). `response.body` es
      // el stream de bytes SSE crudo (`ReadableStream<Uint8Array>`) — antes
      // se devolvía tal cual con un cast mentiroso a
      // `ReadableStream<UIMessageChunk>`, así que `useChat` terminaba
      // leyendo `chunk.type` de un `Uint8Array` (siempre `undefined`) y
      // reventaba al primer `.startsWith(...)` interno. Confirmado leyendo
      // el código real de `DefaultChatTransport.processResponseStream` en
      // node_modules/ai: el propio SDK decodifica con `parseJsonEventStream`
      // + `uiMessageChunkSchema` antes de devolver el stream — un transporte
      // custom tiene que hacer lo mismo, nunca devolver `response.body` sin
      // decodificar.
      return parseJsonEventStream({ stream: response.body, schema: uiMessageChunkSchema }).pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            if (!chunk.success) throw chunk.error;
            controller.enqueue(chunk.value);
          },
        })
      );
    },
    async reconnectToStream() {
      // Sin resumen de stream interrumpido — mismo alcance que el polling
      // corto ya usado para la selección visual asistida, no vale la pena
      // la complejidad de reconexión para este proyecto.
      return null;
    },
  };
}
