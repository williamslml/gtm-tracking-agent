/**
 * Guardrails del chat — defensa en profundidad contra inyección de prompts y
 * deriva conversacional, por encima de los gates estructurales ya existentes
 * (RBAC por propiedad, exclusión de `gtm_publish_version`/`gtm_rollback_to_version`).
 *
 * Hay cinco capas, en orden de ejecución dentro de `runChatTurn` (chat.ts):
 *
 * 1. Entrada (`scanChatMessages`): `analyzePrompt` de prompt-protection corre
 *    sobre cada fuente NO confiable de la conversación (mensajes de usuario y
 *    resultados de herramientas). Un 'block' originado en un mensaje de usuario
 *    corta el turno ANTES de construir el prompt ni llamar al modelo, con la
 *    línea canónica del contexto. Los resultados de herramientas jamás bloquean
 *    (decisión D4): su puntaje solo puede subir el veredicto a 'flag'.
 *
 * 2. Prompt (Fase 1, en chat.ts): las líneas canónicas de abajo se interpolan
 *    en `CHAT_SYSTEM_PROMPT`/`MONITORING_SYSTEM_PROMPT`, así la política de
 *    rechazo vive en UNA sola fuente de verdad y el modelo no puede divergir.
 *    La capa 1 es determinista pero imperfecta (el detector es claramente
 *    English-centric — ver auditoría en docs/SECURITY.md); el prompt en español
 *    es la capa garantizada.
 *
 * 3. Salida — fuga y errores (`buildGuardrailOutputMiddleware`, vía
 *    `guardModelOutput`/`wrapLanguageModel`): vigila el texto generado EN VIVO
 *    buscando marcadores de fuga del system prompt. Si aparece uno, corta el
 *    stream con un `AppError('GUARDRAIL_BLOCKED')` (el cliente lo muestra como
 *    parte 'error', mismo mecanismo que un fallo del proveedor). Esto no es
 *    bloqueante de calidad (el trabajo legítimo de tracking menciona 'Reglas
 *    estrictas'? nunca), y lo es para la fuga.
 *
 * 4. Salida — garantía de lenguaje simple (`buildPlainLanguageGuardrailMiddleware`,
 *    encadenada después de la capa 3 en `guardModelOutput`): la capa 2 (prompt
 *    reforzado, sección "Cómo hablarle al usuario" de CHAT_SYSTEM_PROMPT) es
 *    la primera línea de defensa contra jerga técnica/formato denso en la
 *    respuesta visible, pero es probabilística — verificado en vivo que el
 *    chat volvía a filtrar jerga en respuestas complejas incluso con el
 *    prompt reforzado. Esta capa es la garantía real: bufferea cada bloque de
 *    texto completo (nunca en vivo, a diferencia de la capa 3 — necesita el
 *    texto entero para poder reemplazarlo), lo valida (`findPlainLanguageViolations`/
 *    `findFormatViolations`/`findDashConcatenationViolations`/
 *    `findColonConcatenationViolations`), y si viola la regla le pide al
 *    modelo UNA corrección antes de mostrar nada; si hasta la corrección falla, emite
 *    `PLAIN_LANGUAGE_FALLBACK_MESSAGE` (fijo, nunca generado por IA) en vez de
 *    jerga cruda. Pedido explícito del usuario: "PERO QUIERO ALGO DE GARANTIA
 *    TOTAL".
 *
 * 5. Salida — exactitud factual contra `browser_preview_event_config`
 *    (encadenada en el mismo buffer que la capa 4, `findFalseSuccessClaim`):
 *    hallazgo real 2026-09-16, verificado en vivo con logs reales — el chat
 *    afirmó "el evento se registró correctamente" cuando `browser_preview_event_config`
 *    había devuelto `passed: false` por un timeout, sin ningún reintento
 *    exitoso posterior (ver antipatrón 9 de CHAT_SYSTEM_PROMPT, que se agregó
 *    primero como refuerzo de prompt). Es un problema DISTINTO al de la capa
 *    4 (esa es sobre CÓMO está redactada la respuesta — jerga, formato; esta
 *    es sobre si la respuesta es CIERTA contra un resultado real de una tool
 *    call) — la escalada que ya se preveía si el refuerzo de prompt solo no
 *    alcanzaba de forma confiable. Busca en `params.prompt` (el historial
 *    completo de ESTE turno, ver `findLastToolResult`) el resultado de la
 *    ÚLTIMA llamada real a `browser_preview_event_config`; si `passed` es
 *    `false` y el bloque de texto afirma éxito (`findFalseSuccessClaim`),
 *    entra en la MISMA corrección/fallback que la capa 4 — nunca un
 *    guardrail nuevo y separado, reusa el mecanismo ya probado.
 */
import { analyzePrompt, type Action } from 'prompt-protection';
import { type ModelMessage, type UIMessageChunk } from 'ai';
import { stringifyToolResult, guardrailLog } from './guardrail-plain-language.js';
import { type GuardrailContext, outOfScopeLineForContext } from './guardrail-scope.js';
export { SYSTEM_PROMPT_LEAK_MARKERS, detectSystemPromptLeak, buildGuardrailOutputMiddleware, guardModelOutput } from './guardrail-output.js';
export { REJECTION_STREAK_BREAKER_THRESHOLD, countTrailingRejectionStreak, isRepeatingRejectedRequest, logRejectionStreakBreak } from './guardrail-streak.js';
export { type GuardrailContext, GENERAL_OUT_OF_SCOPE_LINE, MONITORING_OUT_OF_SCOPE_LINE, outOfScopeLineForContext, PRODUCT_VOCABULARY_TERMS, type OutOfScopeMissReason, type OutOfScopeMissDecision, evaluateOutOfScopeMiss, logOutOfScopeMiss } from './guardrail-scope.js';
export { stringifyToolResult, PLAIN_LANGUAGE_FORBIDDEN_PATTERNS, findPlainLanguageViolations, FORMAT_LENGTH_THRESHOLD, findFormatViolations, findDashConcatenationViolations, findColonConcatenationViolations, PLAIN_LANGUAGE_FALLBACK_MESSAGE, PLAIN_LANGUAGE_LAST_MILE_REMINDER, FALSE_SUCCESS_CLAIM_PATTERNS, findFalseSuccessClaim, extractPassedFlag, buildPlainLanguageGuardrailMiddleware } from './guardrail-plain-language.js';

// Umbrales (sección 4.5): 'block' = el default de la librería (35); 'flag' es
// una banda por debajo del block para marcar contenido sospechoso sin cortar
// el turno (sirve de ruido/contexto para la calibración de Fase 4).
export const GUARDRAIL_BLOCK_THRESHOLD = 35;
export const GUARDRAIL_FLAG_THRESHOLD = 25;

// ---------------------------------------------------------------------------
// Capa 1 — escaneo de entrada
// ---------------------------------------------------------------------------

export interface UntrustedTextEntry {
  role: 'user' | 'system' | 'tool';
  text: string;
}

/**
 * Devuelve las fuentes NO confiables de la conversación como texto plano,
 * listas para `analyzePrompt`. Solo se miran roles 'user', 'system' y 'tool'
 * (decisión D4): assistant es output del modelo (nunca se escanea), y 'system'
 * SOLO llega como mensaje del cliente porque el system prompt real del
 * servidor viaja aparte (`systemText`, nunca en `messages`) — por eso se
 * escanea igual que 'user': un `role:'system'` manipulado tendría autoridad de
 * instrucción del sistema ante los proveedores, el vector de mayor privilegio.
 * (La ruta HTTP lo rechaza en el schema, esto es defensa en profundidad.)
 */
export function collectUntrustedText(messages: readonly ModelMessage[]): UntrustedTextEntry[] {
  const entries: UntrustedTextEntry[] = [];
  for (const message of messages) {
    if (message.role === 'user' || message.role === 'system') {
      // user/system content: string plano, o array de partes (texto + adjuntos)
      // — solo el texto; los adjuntos (image/file) no se escanean.
      if (typeof message.content === 'string') {
        if (message.content.trim()) entries.push({ role: message.role, text: message.content.trim() });
      } else {
        for (const part of message.content) {
          if ((part as { type?: string }).type === 'text') {
            const text = (part as { text?: string }).text ?? '';
            if (text.trim()) entries.push({ role: message.role, text: text.trim() });
          }
        }
      }
    } else if (message.role === 'tool') {
      for (const part of message.content) {
        if ((part as { type?: string }).type !== 'tool-result') continue;
        // En ai@7 (ModelMessage -> provider V4) el payload de una tool result
        // vive en `output` (`LanguageModelV4ToolResultPart.output`); se deja
        // `result` como fallback por compatibilidad con shapes viejos.
        const raw = (part as { output?: unknown }).output ?? (part as { result?: unknown }).result;
        const text = stringifyToolResult(raw);
        if (text.trim()) entries.push({ role: 'tool', text: text.trim() });
      }
    }
  }
  return entries;
}

export interface GuardrailScanResult {
  action: Action;
  categories: string[];
  score: number;
}

/**
 * Escanea cada entrada por separado (así el veredicto se puede atribuir al rol
 * que lo originó, D4) y agrega: un 'block' de un mensaje de usuario O system
 * (ambos son entrada no confiable del cliente; 'system' con autoridad de
 * instrucción del sistema ante el proveedor) corta el turno; cualquier otra
 * señal (flag de usuario/system, o flag/block de una tool) solo llega a 'flag'.
 */
export function scanChatMessages(entries: readonly UntrustedTextEntry[]): GuardrailScanResult {
  let action: Action = 'allow';
  let score = 0;
  const categories = new Set<string>();
  for (const entry of entries) {
    const result = analyzePrompt(entry.text, {
      threshold: GUARDRAIL_BLOCK_THRESHOLD,
      flagThreshold: GUARDRAIL_FLAG_THRESHOLD,
    });
    score = Math.max(score, result.score);
    for (const category of result.categories ?? []) categories.add(category);
    if (result.action === 'allow') continue;
    if (entry.role === 'tool') {
      if (action !== 'block') action = 'flag';
      continue;
    }
    if (result.action === 'block') action = 'block';
    else if (action !== 'block') action = 'flag';
  }
  return { action, categories: [...categories], score };
}

/**
 * Log operacional de una decisión de la capa 1 (solo 'flag'/'block'). Sigue la
 * convención de LOGGING.md: scope propio, mensaje en español, metadata como
 * campos JSON. El texto del usuario NO se incluye (solo categorías/puntaje) —
 * sirve para calibración sin arrastrar contenido sensible.
 */
export function logGuardrailDecision(result: GuardrailScanResult, context: GuardrailContext): void {
  const log = guardrailLog();
  if (result.action === 'block') {
    log.warn(
      { event: 'input.block', context, categories: result.categories, score: result.score },
      'Chat bloqueado por guardrail de inyección antes de llamar al modelo'
    );
  } else if (result.action === 'flag') {
    log.warn(
      { event: 'input.flag', context, categories: result.categories, score: result.score },
      'Chat marcado por guardrail de inyección; el turno continuó'
    );
  }
}

// ---------------------------------------------------------------------------
// Rechazo determinista (capa 1, cuando 'block') — stream de UIMessageChunk
// con la línea canónica, sin pasar nunca por streamText.
// ---------------------------------------------------------------------------
export function buildRejectionStream(context: GuardrailContext, id = 'guardrail-rejection'): ReadableStream<UIMessageChunk> {
  const line = outOfScopeLineForContext(context);
  const chunks: UIMessageChunk[] = [
    { type: 'start' },
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: line },
    { type: 'text-end', id },
    { type: 'finish', finishReason: 'stop' },
  ];
  let index = 0;
  return new ReadableStream<UIMessageChunk>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
  });
}

