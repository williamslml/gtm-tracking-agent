/**
 * Tope de pasos por turno y telemetría de costo del chat.
 */
import type { streamText } from 'ai';
import type { AiProvider } from './adapter.js';
import { PROCESS_REPORT_TOOL } from './process-report.js';
import { evaluateOutOfScopeMiss, logOutOfScopeMiss, type GuardrailContext } from './guardrail.js';
import { childLogger } from '../lib/logger.js';

const chatTelemetry = childLogger('chat-telemetry');

/**
 * Tope de pasos por turno de chat (Fase 3, variante B):
 * cada paso del loop multi-step es UN request real al proveedor de IA, así que
 * este número es directamente el consumo de cuota por turno. Default 8 (el
 * comportamiento histórico, riesgo cero de truncar flujos legítimos de 7-8
 * pasos); se baja a 6 SOLO cuando la telemetría de `chat-telemetry` muestre
 * que los turnos legítimos no lo superan. Configurable por env para poder
 * ajustarlo sin deploy.
 */
/**
 * Máximo que se acepta por `CHAT_MAX_STEPS`. El default es 8 y la telemetría
 * (`chat-telemetry`) es la que habilita bajarlo a 6; este techo evita que una
 * configuración equivocada (ej. 999) multiplique la cuota por turno.
 */
export const CHAT_MAX_STEPS_LIMIT = 20;

export const CHAT_MAX_STEPS = (() => {
  const raw = Number(process.env.CHAT_MAX_STEPS ?? '8');
  // Valor inválido (texto, 0, negativo, decimal): se usa el default histórico.
  if (!Number.isInteger(raw) || raw < 1) return 8;
  // Tope superior: cada paso es un request pago al proveedor, así que un valor
  // absurdo por env multiplicaría la cuota sin control. Se acota con aviso en vez
  // de aceptarlo en silencio.
  if (raw > CHAT_MAX_STEPS_LIMIT) {
    childLogger('chat').warn(
      { valor: raw, tope: CHAT_MAX_STEPS_LIMIT },
      'CHAT_MAX_STEPS supera el máximo permitido: se usa el máximo'
    );
    return CHAT_MAX_STEPS_LIMIT;
  }
  return raw;
})();

/**
 * Telemetría del turno (Fase 1): métricas de costo que
 * se loguean por turno en `chat-telemetry` sin costo alguno (se calculan
 * dentro del mismo stream, no disparan ninguna request). `truncated` es la
 * señal de la mitigación de la Fase 3: un turno que llegó al tope de pasos y
 * terminó SIN texto de respuesta final casi seguro quedó cortado a mitad de un
 * flujo legítimo (los pasos son requests, así que el tope se puede alcanzar
 * con tool calls en vuelo).
 */
export interface ChatTurnMetrics {
  steps: number;
  maxSteps: number;
  toolCalls: number;
  text: string;
  finishReason?: string;
}

export interface ChatTurnTelemetry {
  steps: number;
  toolCalls: number;
  textLength: number;
  finishReason?: string;
  truncated: boolean;
}

export function evaluateChatTurn(metrics: ChatTurnMetrics): ChatTurnTelemetry {
  const truncated = metrics.steps >= metrics.maxSteps && metrics.text.trim().length === 0;
  return {
    steps: metrics.steps,
    toolCalls: metrics.toolCalls,
    textLength: metrics.text.length,
    finishReason: metrics.finishReason,
    truncated,
  };
}

type ChatTurnEndEvent = Parameters<NonNullable<Parameters<typeof streamText>[0]['onEnd']>>[0];

/**
 * Cierre del turno: loguea si la respuesta se desvió del alcance y cuántos
 * pasos/requests y tokens consumió (`chat-telemetry`), avisando si el turno
 * quedó cortado por el tope de pasos.
 */
export function logChatTurnEnd(
  event: ChatTurnEndEvent,
  turn: { userId: string; context: GuardrailContext; provider: AiProvider }
): void {
  const { userId, context, provider } = turn;
  const text = event.text ?? '';
  // La tarjeta de proceso no cuenta: no hace nada fuera de la pantalla.
  const toolCalls = (event.toolCalls ?? []).filter((call) => call.toolName !== PROCESS_REPORT_TOOL).length;
  const miss = evaluateOutOfScopeMiss({
    context,
    text,
    toolCalls,
  });
  if (miss.miss) logOutOfScopeMiss({ context, text, reason: miss.reason });

  const metrics = evaluateChatTurn({
    steps: Math.max(0, (event.stepNumber ?? -1) + 1),
    maxSteps: CHAT_MAX_STEPS,
    toolCalls,
    text,
    finishReason: event.finishReason,
  });
  chatTelemetry.info(
    {
      userId,
      context,
      provider,
      model: (event.model as { modelId?: string } | undefined)?.modelId,
      ...metrics,
      inputTokens: event.usage?.inputTokens,
      outputTokens: event.usage?.outputTokens,
      totalTokens: event.usage?.totalTokens,
    },
    'chat turn complete'
  );
  if (metrics.truncated) {
    chatTelemetry.warn(
      {
        userId,
        context,
        steps: metrics.steps,
        maxSteps: CHAT_MAX_STEPS,
        toolCalls,
      },
      'chat turn truncated by step cap — posible flujo legítimo cortado'
    );
  }
}
