/**
 * Circuit breaker de racha de rechazos del guardrail: corta solo cuando el usuario repite el pedido ya rechazado.
 */
import { type ModelMessage } from 'ai';
import { guardrailLog } from './guardrail-plain-language.js';
import { type GuardrailContext, outOfScopeLineForContext } from './guardrail-scope.js';

// ---------------------------------------------------------------------------
// Circuit breaker de racha de rechazo (robustez de costo, auditado 2026-09-15
// a pedido del usuario — ver 9.5 para el resto del
// gate). Generaliza el rechazo determinista de capa 1: si los últimos N
// turnos del asistente en ESTE hilo fueron, cada uno, exactamente la línea
// canónica del contexto — ya sea porque capa 1 los cortó antes de llegar al
// modelo, o porque el modelo obedeció la regla de "reproducila palabra por
// palabra, sin parafrasear" de CHAT_SYSTEM_PROMPT/MONITORING_SYSTEM_PROMPT —
// el próximo turno se corta IGUAL sin llamar al modelo, hasta que aparezca un
// turno del asistente que no sea ese rechazo exacto (ahí la racha se corta
// sola). Es distinto de un clasificador de contenido: nunca predice nada
// sobre un mensaje nuevo, solo cuenta output YA producido y ya observado en
// este mismo hilo — cero riesgo de falso positivo sobre un pedido legítimo,
// porque un pedido legítimo nunca hace que el asistente responda la línea
// canónica.
//
// No hay estado de servidor nuevo: el array `messages` que reenvía el
// cliente en cada request YA incluye el historial completo (ver routes.ts,
// "no persiste historial de conversación"), así que la racha se reconstruye
// leyendo ese mismo array — no hace falta un Map en memoria ni un id de hilo
// estable, que hoy no existe en el contrato del endpoint.
// ---------------------------------------------------------------------------

export const REJECTION_STREAK_BREAKER_THRESHOLD = 4;

function normalizeForStreakComparison(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Cuenta, desde el final del historial hacia atrás, cuántos turnos
 * CONSECUTIVOS del asistente fueron exactamente la línea canónica del
 * contexto (sin texto extra, sin tool calls — un rechazo real nunca llama
 * herramientas). Los turnos de 'user'/'system'/'tool' intercalados no cortan
 * la racha (son el pedido que generó cada rechazo, no un turno del asistente
 * en sí); el primer turno del asistente que no matchea exacto sí la corta.
 */
export function countTrailingRejectionStreak(messages: readonly ModelMessage[], context: GuardrailContext): number {
  const canonical = normalizeForStreakComparison(outOfScopeLineForContext(context));
  let streak = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== 'assistant') continue;
    let text = '';
    let hasNonText = false;
    if (typeof message.content === 'string') {
      text = message.content;
    } else {
      const textParts: string[] = [];
      for (const part of message.content) {
        if ((part as { type?: string }).type === 'text') textParts.push((part as { text?: string }).text ?? '');
        else hasNonText = true;
      }
      text = textParts.join('');
    }
    if (hasNonText || normalizeForStreakComparison(text) !== canonical) break;
    streak += 1;
  }
  return streak;
}

/** Log operacional cuando el circuit breaker corta un turno sin llamar al modelo — mismo criterio de LOGGING.md que `logGuardrailDecision`. */
/** Texto plano de un mensaje del modelo (partes `text` unidas). */
function extractMessageText(message: ModelMessage): { text: string; hasNonText: boolean } {
  if (typeof message.content === 'string') return { text: message.content, hasNonText: false };
  const textParts: string[] = [];
  let hasNonText = false;
  for (const part of message.content) {
    if ((part as { type?: string }).type === 'text') textParts.push((part as { text?: string }).text ?? '');
    else hasNonText = true;
  }
  return { text: textParts.join(''), hasNonText };
}

/**
 * ¿El usuario está REPITIENDO el pedido que ya se rechazó?
 *
 * Es la única situación en la que el circuit breaker ahorra costo sin dejar a
 * alguien sin respuesta. Antes cortaba cualquier turno con N rechazos previos, así
 * que un pedido legítimo después de cuatro mensajes coloquiales quedaba sin
 * responder **y la conversación no se recuperaba nunca** (el cliente persiste la
 * línea canónica, la racha no baja): había que abrir un chat nuevo (auditoría
 * 2026-09-19).
 */
export function isRepeatingRejectedRequest(
  messages: readonly ModelMessage[],
  context: GuardrailContext
): boolean {
  const canonical = normalizeForStreakComparison(outOfScopeLineForContext(context));

  let ultimoUsuario = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === 'user') {
      ultimoUsuario = i;
      break;
    }
  }
  if (ultimoUsuario === -1) return false;

  // El assistant inmediatamente anterior tiene que ser un rechazo canónico.
  const anterior = messages[ultimoUsuario - 1];
  if (!anterior || anterior.role !== 'assistant') return false;
  const textoAnterior = extractMessageText(anterior);
  if (textoAnterior.hasNonText || normalizeForStreakComparison(textoAnterior.text) !== canonical) return false;

  // Y el pedido actual tiene que ser el mismo que precedió a ese rechazo.
  let usuarioPrevio = -1;
  for (let i = ultimoUsuario - 2; i >= 0; i -= 1) {
    if (messages[i]!.role === 'user') {
      usuarioPrevio = i;
      break;
    }
  }
  if (usuarioPrevio === -1) return false;

  const actual = extractMessageText(messages[ultimoUsuario]!);
  const previo = extractMessageText(messages[usuarioPrevio]!);
  return normalizeForStreakComparison(actual.text) === normalizeForStreakComparison(previo.text);
}

export function logRejectionStreakBreak(streak: number, context: GuardrailContext): void {
  guardrailLog().warn(
    { event: 'rejection_streak.break', context, streak },
    'Racha de rechazos consecutivos alcanzó el umbral; se cortó el turno sin llamar al modelo'
  );
}
