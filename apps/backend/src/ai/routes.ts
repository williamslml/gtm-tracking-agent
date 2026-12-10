/**
 * Endpoint del chat — ver REQUIREMENTS.md, pantalla "② Chat".
 * No persiste historial de conversación (no hay ninguna tabla documentada
 * para eso en DATABASE.md): el cliente manda el array de mensajes completo
 * en cada request, mismo patrón que `useChat` del AI SDK espera del lado
 * de `ui/`.
 *
 * Streaming real (respuesta como `UIMessageChunk`s, no un JSON al final del
 * turno): `useChat` manda `messages` en formato `UIMessage` (`{id, role,
 * parts}`), no el `ModelMessage` (`{role, content}`) que espera `streamText`
 * — `convertToModelMessages` hace esa conversación acá, antes de llamar a
 * `runChatTurn`. La respuesta se pipea directo a `reply.raw` vía
 * `reply.hijack()` (le saca a Fastify el control de la respuesta — necesario
 * para escribir el stream a mano en vez de dejar que Fastify serialice un
 * valor de retorno normal).
 *
 * Fase 5: el endpoint ahora acepta un parámetro `context` ('general' |
 * 'monitoring') que determina si se usa el chat general o el widget de
 * monitoreo del dashboard. El contexto default es 'general'.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { convertToModelMessages, pipeUIMessageStreamToResponse, type UIMessage } from 'ai';
import { runChatTurn, type ChatContext } from './chat.js';
import { requireSelf } from '../lib/authorize.js';
import { checkRateLimit } from '../lib/rate-limit.js';

const uiMessagePartSchema = z.record(z.string(), z.unknown());

// Robustez de costo (auditoría de los guardrails, 2026-09-15): tope
// de caracteres por mensaje — generoso para un pedido de tracking real
// (incluso pegando un ejemplo de evento en JSON), pero corta el caso de
// pegar un texto masivo de relleno. No va dentro de `uiMessagePartSchema`
// (que tiene que seguir siendo laxo para aceptar cualquier shape de parte:
// texto, archivo, tool-invocation) — se suma el texto de las partes 'text' de
// cada mensaje y se valida con `.refine()` sobre el mensaje completo.
const MAX_TEXT_CHARS_PER_MESSAGE = 8_000;

function totalTextChars(parts: readonly Record<string, unknown>[]): number {
  return parts.reduce((sum, part) => {
    if (part.type !== 'text' || typeof part.text !== 'string') return sum;
    return sum + part.text.length;
  }, 0);
}

// El rol 'system' se rechaza a propósito (auditoría de los guardrails,
// 2026-09-14): el único system prompt del sistema lo arma el servidor
// (`systemText` en runChatTurn, nunca llega como mensaje del cliente) y
// `useChat` de este frontend solo produce roles 'user'/'assistant'. Un
// mensaje `role: 'system'` de un cliente manipulado `convertToModelMessages`
// lo convierte en un ModelMessage `role: 'system'` que los proveedores tratan
// con autoridad de instrucción del sistema — colándose por ENCIMA de todas las
// capas de guardrail (el scanner solo mira user/tool/system, y la Fase 1
// protege el systemText del servidor). Rechazarlo aquí lo vuelve imposible por
// HTTP; el scanner igualmente lo trata como no confiable por si un caller
// directo de `runChatTurn` lo pasara por otro camino (defensa en profundidad).
const uiMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    metadata: z.unknown().optional(),
    // Tope de partes por mensaje: un cliente manipulado podía mandar cientos de
    // miles de partes (costo/latencia y error de contexto en el proveedor) —
    // auditoría 2026-09-19.
    parts: z.array(uiMessagePartSchema).max(200),
  })
  .refine((message) => totalTextChars(message.parts) <= MAX_TEXT_CHARS_PER_MESSAGE, {
    message: `Cada mensaje tiene un máximo de ${MAX_TEXT_CHARS_PER_MESSAGE} caracteres.`,
  });

/**
 * `selectedEventId` viaja en `metadata` del ÚLTIMO mensaje `role: 'user'` —
 * lo manda `chat-first-message-form.tsx` cuando el usuario elige un evento
 * de Knowledge en el formulario guiado (dato estructurado, nunca texto a
 * interpretar). `convertToModelMessages` descarta `metadata` al convertir a
 * `ModelMessage`, así que hay que leerlo ACÁ, antes de esa conversión —
 * `runChatTurn`/`buildSystemPrompt` ya no tienen forma de verlo después.
 */
export function extractSelectedEventId(messages: z.infer<typeof chatBodySchema>['messages']): string | undefined {
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  const metadata = lastUserMessage?.metadata;
  if (!metadata || typeof metadata !== 'object') return undefined;
  const value = (metadata as Record<string, unknown>).selectedEventId;
  return typeof value === 'string' ? value : undefined;
}

const chatBodySchema = z.object({
  // Ventana de contexto acotada (pedido explícito, 2026-09-15): el cliente
  // reenvía las últimas 40 mensajes por diseño (CHAT_HISTORY_WINDOW en el
  // frontend); acá se la refuerza como defensa con un margen, para que ningún
  // caller pueda mandar un historial ilimitado que infle tokens/latencia.
  messages: z.array(uiMessageSchema).min(1).max(50),
  activePropertyAliases: z.array(z.string().max(200)).max(50).optional(),
  /** Fase 5: contexto del chat — 'general' (default) o 'monitoring' (widget de monitoreo en el dashboard) */
  context: z.enum(['general', 'monitoring']).optional().default('general'),
});

export function registerChatRoutes(app: FastifyInstance): void {
  app.post<{ Params: { userId: string }; Body: unknown }>('/api/users/:userId/chat', async (request, reply) => {
    const { userId } = request.params;
    const session = await requireSelf(request, userId);

    // Bug real corregido (2026-09-15, hallazgo del usuario: "revisa si el
    // guardrails chat... no estará protegiendo nuestros tokens ante
    // conversaciones de tonterías"): los guardrails deliberadamente
    // nunca bloquea contenido "fuera de alcance" (charla genérica, chistes,
    // temas ajenos) ANTES del modelo — el detector de entrada (Fase 2) solo
// reconoce patrones de inyección/jailbreak, nunca "tonterías" (ver 4.4 del
// diseño), a propósito, para no construir un clasificador semántico
    // frágil. Eso significa que CUALQUIER mensaje sin sentido en español (el
    // caso común, dado que el detector es English-centric) llega igual al
    // modelo real con el system prompt completo (`CHAT_SYSTEM_PROMPT`, ~5000
    // tokens solo de prompt, más Knowledge/políticas/tools) — el rechazo lo
    // produce el modelo, no gratis. Sin ningún límite de frecuencia en este
    // endpoint, alguien (o un cliente con un bug en loop) podía mandar
    // mensajes sin parar y quemar tokens reales sin ningún freno. Nunca fue
    // parte del alcance de ese plan (que es de seguridad, no de costo) — este
    // es el freno de costo que faltaba, mismo patrón ya usado en
    // `ai/model-config-routes.ts`/`browser/element-pick-routes.ts`. 20/min es
    // generoso para un uso real (una respuesta tarda varios segundos), pero
    // pone un techo real al peor caso.
    checkRateLimit(`chat:${userId}`, { max: 20, windowMs: 60_000 });

    const body = chatBodySchema.parse(request.body);
    const modelMessages = await convertToModelMessages(body.messages as UIMessage[]);

    // El cliente puede cerrar la conexión en cualquier momento (cerrar la
    // pestaña o "Detener"): se ata un AbortController al socket y se propaga
    // hasta el modelo y las herramientas (auditoría 2026-09-19).
    const abortController = new AbortController();
    const onClose = () => abortController.abort();
    request.raw.once('close', onClose);
    reply.raw.once('close', onClose);

    const stream = await runChatTurn({
      userId,
      messages: modelMessages,
      activePropertyAliases: body.activePropertyAliases,
      activeOrganizationId: session.activeOrganizationId,
      context: body.context as ChatContext,
      selectedEventId: extractSelectedEventId(body.messages),
      abortSignal: abortController.signal,
    });

    reply.hijack();
    await pipeUIMessageStreamToResponse({ response: reply.raw, stream });
  });
}
