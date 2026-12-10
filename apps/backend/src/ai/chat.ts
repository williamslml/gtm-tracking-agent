/**
 * El loop de chat real — conecta getModelForUser() (adapter.ts) con las
 * herramientas del servidor MCP (mcp-client.ts) vía streamText() del AI
 * SDK. Hasta acá, Fase 2 había construido las dos mitades por separado sin
 * conectarlas; esto es lo que las une.
 *
 * REQUIREMENTS.md, pantalla "② Chat": "Nunca ejecuta una publicación real
 * desde aquí, aunque se le pida explícitamente — siempre deriva al panel de
 * aprobación". gtm_publish_version/gtm_rollback_to_version ya están
 * bloqueadas estructuralmente (exigen un approvalRecordId que solo existe
 * si un humano lo generó desde el panel — ver src/approval/store.ts), pero
 * acá además se las excluye del set de tools que ve el modelo: defensa en
 * profundidad, no solo el gate server-side.
 */
import { streamText, stepCountIs, toUIMessageStream, type ModelMessage, type ToolSet, type UIMessageChunk } from 'ai';
import { getModelForUser } from './adapter.js';
import { chatGptErrorMessage } from './chatgpt-errors.js';
import { buildProcessReportTool, PROCESS_REPORT_TOOL, processReported } from './process-report.js';
import { getSharedMcpClient } from './mcp-client.js';
import { REJECTION_STREAK_BREAKER_THRESHOLD, buildRejectionStream, collectUntrustedText, countTrailingRejectionStreak, guardModelOutput, isRepeatingRejectedRequest, logGuardrailDecision, logRejectionStreakBreak, scanChatMessages, type GuardrailContext } from './guardrail.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { listAccessiblePropertiesForUser, PROPERTY_ROLE_RANK } from '../access/property-access.js';
import { listOrganizationContainerRoles } from '../gtm/container-roles.js';
import { listKnowledge } from '../gtm/knowledge.js';

const chatLog = childLogger('chat');

import { CHAT_SYSTEM_PROMPT, MONITORING_SYSTEM_PROMPT } from './chat-prompt.js';
import { buildMonitoringTools, buildMonitoringHealthSummary } from './chat-monitoring-tools.js';
import { restrictToolsToAccessibleProperties } from './chat-tool-access.js';
import { buildSystemPrompt } from './chat-system-prompt.js';
import { applyPromptCaching } from './chat-caching.js';
import { CHAT_MAX_STEPS, logChatTurnEnd } from './chat-telemetry.js';
export { CHAT_MAX_STEPS_LIMIT, CHAT_MAX_STEPS, type ChatTurnMetrics, type ChatTurnTelemetry, evaluateChatTurn } from './chat-telemetry.js';
export { stripExampleSentence, buildSystemPrompt } from './chat-system-prompt.js';
export { type MonitoringToolDeps, buildMonitoringTools } from './chat-monitoring-tools.js';

// Se re-exportan para no cambiar a ningún consumidor (tests incluidos).
export { CHAT_SYSTEM_PROMPT, MONITORING_SYSTEM_PROMPT };

export type ChatContext = 'general' | 'monitoring';

/** Solo el texto plano de un ModelMessage (string o array de partes `{type:'text'}`) — mismo patrón que `collectUntrustedText` en guardrail.ts, pero sin el prefijo de rol: acá solo hace falta el texto para chequear si ya trae una URL, no para escanearlo. */
function extractMessageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .filter((part): part is { type: 'text'; text: string } => (part as { type?: string }).type === 'text')
    .map((part) => part.text)
    .join('\n');
}

const EXCLUDED_TOOL_NAMES = new Set(['gtm_publish_version', 'gtm_rollback_to_version']);

function excludePublishTools(tools: ToolSet): ToolSet {
  return Object.fromEntries(Object.entries(tools).filter(([name]) => !EXCLUDED_TOOL_NAMES.has(name)));
}

export interface ChatTurnInput {
  userId: string;
  messages: ModelMessage[];
  /** Propiedades elegidas en el selector obligatorio del Chat — ver buildSystemPrompt()/restrictToolsToAccessibleProperties(). Nunca se confía en el valor tal cual, se intersecta contra `accessible` antes de usarse. */
  activePropertyAliases?: string[];
  /** Organización activa de la sesión (`session.activeOrganizationId`, ver src/lib/session-auth.ts) — solo para leer la política de ubicación de tags, ver buildSystemPrompt(). */
  activeOrganizationId?: string | null;
  /** Contexto del chat: 'general' (chat principal, Fase 2) o 'monitoring' (widget de monitoreo, Fase 5). Determina el system prompt, las tools disponibles y el health summary inyectado. */
  context?: ChatContext;
  /** Id del evento de Knowledge elegido en el formulario guiado del primer mensaje (`metadata.selectedEventId` del último mensaje `role: 'user'`, extraído en `ai/routes.ts` ANTES de `convertToModelMessages` — ver buildSystemPrompt()). Ausente si el usuario escribió directamente. */
  selectedEventId?: string;
  /**
   * Señal de cancelación del turno: la ruta la ata al socket del cliente, así que
   * cerrar la pestaña o apretar "Detener" corta el modelo y las herramientas
   * (auditoría 2026-09-19). Sin esto el backend seguía consumiendo tokens y podía
   * seguir ejecutando herramientas mutantes sin que nadie lo supiera.
   */
  abortSignal?: AbortSignal;
}

export interface ChatTurnDeps {
  getModelForUser: typeof getModelForUser;
  getSharedMcpClient: typeof getSharedMcpClient;
  streamText: typeof streamText;
}

const defaultDeps: ChatTurnDeps = { getModelForUser, getSharedMcpClient, streamText };

/**
 * Guardrail de entrada (Fase 2): se corre ANTES de resolver el modelo y de
 * construir el prompt. Devuelve el stream de rechazo si el turno se corta, o
 * `undefined` si sigue.
 */
function inputGuardrailRejection(
  messages: ModelMessage[],
  context: GuardrailContext
): ReadableStream<UIMessageChunk> | undefined {
  // Un 'block' corta el turno con la línea canónica del contexto sin pasar
  // nunca por streamText; un 'flag' continúa (por diseño, D4) y queda en el log
  // para calibración.
  const scanned = scanChatMessages(collectUntrustedText(messages));
  if (scanned.action === 'block') {
    logGuardrailDecision(scanned, context);
    return buildRejectionStream(context);
  }
  if (scanned.action === 'flag') logGuardrailDecision(scanned, context);

  // Circuit breaker de racha de rechazo (robustez de costo, ver guardrail.ts):
  // corta SÓLO si el hilo ya lleva REJECTION_STREAK_BREAKER_THRESHOLD turnos
  // seguidos de rechazo exacto Y el usuario está repitiendo el pedido que ya se
  // rechazó (un bucle real), sin resolver modelo/tools ni llamar a streamText.
  // Antes cortaba cualquier turno con N rechazos previos, así que un pedido
  // legítimo después de cuatro mensajes coloquiales quedaba sin respuesta y la
  // conversación no se recuperaba nunca (auditoría 2026-09-19).
  const rejectionStreak = countTrailingRejectionStreak(messages, context);
  if (rejectionStreak >= REJECTION_STREAK_BREAKER_THRESHOLD && isRepeatingRejectedRequest(messages, context)) {
    logRejectionStreakBreak(rejectionStreak, context);
    return buildRejectionStream(context);
  }
  return undefined;
}

/**
 * Tools y system prompt del turno según el contexto: el chat de monitoreo usa
 * tools inline (Fase 5) y el general las del servidor MCP, sin las de
 * publicación y acotadas a las propiedades accesibles.
 */
async function prepareToolsAndPrompt(
  input: ChatTurnInput,
  deps: ChatTurnDeps,
  context: GuardrailContext
): Promise<{ tools: ToolSet; systemText: string }> {
  const accessible = await listAccessiblePropertiesForUser(input.userId, input.activeOrganizationId);

  if (context === 'monitoring') {
    const tools = buildMonitoringTools(accessible, input.activePropertyAliases);
    const healthSummary = await buildMonitoringHealthSummary(accessible, input.activePropertyAliases);
    const activeList = accessible
      .filter((a) => input.activePropertyAliases?.includes(a.propertyAlias))
      .map((a) => `- ${a.propertyAlias} (rol: ${a.role})`)
      .join('\n');
    return { tools, systemText: `${MONITORING_SYSTEM_PROMPT}\n\nPropiedades activas:\n${activeList}\n\n${healthSummary}` };
  }

  const viewableProperties = new Set(accessible.map((a) => a.propertyAlias));
  const editableProperties = new Set(
    accessible.filter((a) => PROPERTY_ROLE_RANK[a.role] >= PROPERTY_ROLE_RANK.editor).map((a) => a.propertyAlias)
  );
  const activePropertyAliases =
    input.activePropertyAliases && input.activePropertyAliases.length > 0 ? new Set(input.activePropertyAliases) : null;
  const mcpClient = await deps.getSharedMcpClient();
  const allTools = await mcpClient.tools();
  const tools: ToolSet = {
    // Solo presentación: no toca propiedades, así que va fuera del control de acceso.
    // Primero, para que el corte de caché siga en la última tool MCP.
    [PROCESS_REPORT_TOOL]: buildProcessReportTool(),
    ...restrictToolsToAccessibleProperties(
      excludePublishTools(allTools),
      viewableProperties,
      editableProperties,
      activePropertyAliases,
      input.userId
    ),
  };
  const containerRoles = input.activeOrganizationId
    ? await listOrganizationContainerRoles(input.activeOrganizationId)
    : undefined;
  const knowledge = input.activeOrganizationId ? await listKnowledge(input.activeOrganizationId) : undefined;
  const isFirstTurn = !input.messages.some((message) => message.role === 'assistant');
  const firstUserMessage = input.messages.find((message) => message.role === 'user');
  const systemText = buildSystemPrompt(
    accessible,
    input.activePropertyAliases,
    containerRoles,
    isFirstTurn,
    knowledge,
    input.selectedEventId,
    firstUserMessage ? extractMessageText(firstUserMessage) : undefined
  );
  return { tools, systemText };
}

/**
 * Devuelve el stream de `UIMessageChunk` listo para pipear a la respuesta
 * HTTP (`pipeUIMessageStreamToResponse` en `ai/routes.ts`) — nunca un
 * objeto ya resuelto: `streamText` no espera a que termine el turno, así
 * que a esta altura el modelo puede no haber ni arrancado a responder
 * todavía.
 */
export async function runChatTurn(
  input: ChatTurnInput,
  deps: ChatTurnDeps = defaultDeps
): Promise<ReadableStream<UIMessageChunk>> {
  const context: GuardrailContext = input.context ?? 'general';

  const rejection = inputGuardrailRejection(input.messages, context);
  if (rejection) return rejection;

  const { model, provider } = await deps.getModelForUser(input.userId);
  const { tools, systemText } = await prepareToolsAndPrompt(input, deps, context);

  const promptCaching = applyPromptCaching(systemText, tools, provider, input.messages);
  // Guardrail de salida (Fase 3): envuelve el modelo REAL (objeto) con el
  // middleware que vigila el stream por fuga del system prompt. Los tests que
  // inyectan un modelo string ('fake-model') pasan por aquí sin envolverse.
  const guardedModel = typeof model === 'object' && model !== null ? guardModelOutput(model) : model;
  const result = deps.streamText({
    model: guardedModel,
    system: promptCaching.system,
    messages: promptCaching.messages,
    tools: promptCaching.tools,
    stopWhen: [stepCountIs(CHAT_MAX_STEPS), processReported],
    // Cancelación real (auditoría 2026-09-19): si el usuario cierra la pestaña
    // o aprieta "Detener", el turno del modelo y sus herramientas se cortan acá.
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    // Telemetría de deriva (Fase 3, ver guardrail.ts) + telemetría de costo
    // del turno (Fase 1): ambas métricas salen del mismo stream, cero requests extra.
    onEnd: (event) => logChatTurnEnd(event, { userId: input.userId, context, provider }),
  });

  return toUIMessageStream({
    stream: result.fullStream,
    onError: (error) => {
      if (error instanceof AppError) return error.message;
      // Límite del plan de ChatGPT: es esperable y la persona necesita saberlo.
      const planMessage = chatGptErrorMessage(error);
      if (planMessage) return planMessage;
      // No se oculta el error sin dejar rastro: antes cualquier fallo inesperado
      // del SDK devolvía el texto genérico y no quedaba traza para diagnosticar
      // (auditoría 2026-09-19).
      chatLog.error({ err: error, userId: input.userId, context }, 'error inesperado en el turno de chat');
      return 'No se pudo obtener respuesta del modelo de IA, revisa la conexión en Ajustes.';
    },
    // Bug real encontrado y confirmado (2026-09-15, reportado por el
    // usuario): con un modelo que razona (ej. `nvidia/nemotron-3-ultra-550b-a55b:free`
    // vía OpenRouter), `toUIMessageStream` reenvía sus partes
    // `reasoning-start`/`reasoning-delta`/`reasoning-end` al cliente por
    // default (`sendReasoning` es `true` si no se pisa). El chat nunca
    // muestra razonamiento (ver messageText() en chat-panel.tsx, que solo
    // lee partes `type: 'text'`) y el stream que llega al navegador es
    // perfectamente válido (confirmado leyendo el body crudo un pedido real
    // contra este endpoint) — el bug está en cómo el cliente
    // (`@ai-sdk/react`) procesa esas partes de razonamiento, no en nada de
    // este archivo ni del guardrail: terminaba en "Cannot read properties of
    // undefined (reading 'startsWith')" y el chat se quedaba colgado en
    // "Escribiendo…". Como nunca se usan del lado del cliente, la solución
    // real es no mandarlas.
    sendReasoning: false,
    // Hora de envío del mensaje del asistente (pedido explícito, mostrada
    // bajo cada burbuja en el frontend, ver lib/chat-transport.ts). Se pone
    // acá, no en el cliente: el momento real es cuando el modelo empieza a
    // responder (evento `start`), no cuando el navegador recibe el primer
    // chunk del stream. Este callback corre por CADA parte del stream (no
    // solo 'start'/'finish', pese a lo que sugiere el comentario del tipo)
    // — devolver `undefined` en el resto de las partes evita que se reenvíe un chunk
    // `message-metadata` duplicado antes/después de cada una. `tool-result`
    // aporta la hora de cada paso de la tarjeta de proceso (se fusiona).
    messageMetadata: ({ part }) => {
      if (part.type === 'start') return { sentAt: Date.now() };
      if (part.type === 'tool-result') return { stepTimes: { [part.toolCallId]: Date.now() } };
      return undefined;
    },
  });
}
