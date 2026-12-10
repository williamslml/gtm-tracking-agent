/**
 * Salida en lenguaje claro: detecta jerga y formatos prohibidos en las respuestas.
 */
import { type LanguageModelMiddleware } from 'ai';
import { childLogger } from '../lib/logger.js';

/**
 * Extrae el texto de UN payload de tool result, tolerando el shape real de la
 * API: texto plano, shape tipado de ai@7 (`{ type: 'text', value }` /
 * `{ type: 'json', value }`), objeto MCP (`{ content: [{ type: 'text', text }] }`),
 * objeto de datos (→ JSON.stringify), o nada (→ '').
 */
export function stringifyToolResult(result: unknown): string {
  if (result === undefined || result === null) return '';
  if (typeof result === 'string') return result;
  if (typeof result !== 'object') return String(result);
  // Shape tipado de ai@7 (LanguageModelV4ToolResultOutput / ToolResultOutput):
  // `{ type: 'text'|'json', value }` — desarmarlo antes que el resto.
  const typed = result as { type?: unknown; value?: unknown };
  if (typed.type === 'text') return typeof typed.value === 'string' ? typed.value : '';
  if (typed.type === 'json') {
    try {
      return typed.value === undefined ? '' : JSON.stringify(typed.value);
    } catch {
      return String(typed.value);
    }
  }
  const content = (result as { content?: unknown }).content;
  if (Array.isArray(content)) {
    const texts = content
      .filter(
        (part): part is { type: string; text: string } =>
          !!part &&
          typeof part === 'object' &&
          (part as { type?: unknown }).type === 'text' &&
          typeof (part as { text?: unknown }).text === 'string'
      )
      .map((part) => part.text);
    if (texts.length) return texts.join('\n');
  }
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

export const guardrailLog = () => childLogger('chat.guardrail');

// ---------------------------------------------------------------------------
// Capa 4 — garantía de lenguaje simple en la salida (pedido explícito del
// usuario: "PERO QUIERO ALGO DE GARANTIA TOTAL" — el prompt reforzado
// (CHAT_SYSTEM_PROMPT, sección "Cómo hablarle al usuario") es la primera
// línea de defensa, probabilística; esta capa es la garantía real. Sigue el
// patrón oficial de middleware "guardrails" del AI SDK
// (https://ai-sdk.dev/docs/ai-sdk-core/middleware) — ese ejemplo censura
// palabras sueltas con `wrapGenerate` y advierte explícitamente que
// "streaming guardrails are difficult to implement, because you do not know
// the full content of the stream until it's finished". Acá SÍ hace falta
// streaming (`runChatTurn` usa `streamText`) y censurar palabras dejaría
// huecos ilegibles ("El <REDACTED> fue creado con <REDACTED>...", viola la
// regla de "siempre legible") — así que en vez de censurar, se bufferea el
// bloque de texto completo, se valida, y si hace falta se le pide al modelo
// que lo reescriba antes de que el usuario vea nada.
// ---------------------------------------------------------------------------

/**
 * Vocabulario prohibido en la respuesta visible — mismo criterio exacto que
 * "Cómo hablarle al usuario" en CHAT_SYSTEM_PROMPT (apps/backend/src/ai/chat.ts).
 * Cualquier cambio a esa sección del prompt debe reflejarse acá (hay un test
 * que corre este detector contra los antipatrones/patrones literales del
 * prompt para que no se desincronicen).
 */
export const PLAIN_LANGUAGE_FORBIDDEN_PATTERNS: RegExp[] = [
  /\b(gtm|browser)_[a-z][a-z_]*\b/i, // nombres crudos de tools (gtm_*/browser_*)
  /<[a-z][a-z0-9]*>/i, // etiquetas HTML (<a>, <button>, etc.)
  /\bEventConfig\b/,
  /\binnerText\b/,
  /\bdataLayer\b/i,
  /\btagId\b/i,
  /\bsessionId\b/i,
  /\bpickId\b/i,
  /\bworkspaceId\b/i,
  /GOOGLE_SERVICE_ACCOUNT_JSON/,
  /\bService Account\b/i,
  /\bOAuth\b/,
  /\baccessToken\b/i,
  /\bCustom HTML\b/i,
  /html\s*>\s*body/i, // selector CSS literal tipo "html > body ..."
  /[.#][a-z][\w-]*\s*>\s*[a-z]/i, // selector CSS con combinador " > " (ej. "section.grid > a.group")
];

/** Devuelve los fragmentos de `text` que violan el vocabulario prohibido — vacío = cumple. */
export function findPlainLanguageViolations(text: string): string[] {
  const violations: string[] = [];
  for (const pattern of PLAIN_LANGUAGE_FORBIDDEN_PATTERNS) {
    const match = text.match(pattern);
    if (match) violations.push(match[0]);
  }
  return violations;
}

/**
 * Pedido explícito ("HAZLO ROBUSTO" sobre formato — viñetas, numeración,
 * párrafos): la garantía no es solo de vocabulario, también de que la
 * respuesta nunca sea un bloque de texto denso sin estructura (regla
 * "Formato" de CHAT_SYSTEM_PROMPT). Heurística determinística: un texto
 * largo, sin ningún salto de párrafo NI ningún marcador de lista, es un
 * bloque denso — nunca se marca una respuesta corta de una sola idea (el
 * propio umbral de longitud ya la exime, igual que la regla del prompt: "una
 * respuesta de una sola idea simple no necesita viñetas").
 */
export const FORMAT_LENGTH_THRESHOLD = 220;

const LIST_MARKER_PATTERN = /(^|\n)\s*(-|\d+\.)\s/;

/** Devuelve un motivo (para logging) si `text` es un bloque denso sin estructura — vacío = cumple. */
export function findFormatViolations(text: string): string[] {
  if (text.length <= FORMAT_LENGTH_THRESHOLD) return [];
  const hasParagraphBreak = text.includes('\n\n');
  const hasListMarker = LIST_MARKER_PATTERN.test(text);
  if (hasParagraphBreak || hasListMarker) return [];
  return ['bloque de texto denso sin párrafos ni viñetas/numeración'];
}

/**
 * Mismo criterio que la regla "Prohibido el patrón 'Texto A - Texto B'" del
 * skill `ui-component` (hoy solo se auditaba contra copy ESTÁTICO del
 * frontend — hallazgo real del usuario, 2026-09-16: "Si sabes a que me
 * refería no?" sobre texto GENERADO por el modelo, que esta capa nunca
 * verificaba). Concatenar dos ideas completas con un guion en una sola
 * oración ("El seguimiento quedó creado - ya puedes revisarlo en Pendientes")
 * viola la misma regla de legibilidad que la jerga técnica o el bloque denso.
 * La raya "—" y el guion medio "–" cumplen exactamente la misma función de
 * fusión que el guion corto "-" (encontrado en la práctica: el propio prompt
 * usaba "—" para unir dos ideas, algo que el chequeo original no detectaba),
 * así que cuentan como el mismo patrón.
 *
 * Heurística: por oración (separando en `.`/`!`/`?`/salto de línea), buscar
 * un guion/raya rodeado de espacios donde AMBOS lados tengan 3+ palabras —
 * eso distingue una concatenación real de dos ideas de usos legítimos de
 * guion (rango "2024 - 2025", ítem corto de una lista) sin necesitar una
 * lista de excepciones. Las líneas que ya son viñetas (`LIST_MARKER_PATTERN`)
 * se excluyen: un guion de viñeta al inicio de línea no es este patrón.
 */
const SENTENCE_SPLIT_PATTERN = /(?<=[.!?])\s+|\n+/;

const MID_SENTENCE_DASH_PATTERN = /^(.*\S)\s[-—–]\s(\S.*)$/;

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Devuelve la(s) oración(es) que concatenan dos ideas con un guion en un mismo string — vacío = cumple. */
export function findDashConcatenationViolations(text: string): string[] {
  const violations: string[] = [];
  for (const sentence of text.split(SENTENCE_SPLIT_PATTERN)) {
    const trimmed = sentence.trim();
    if (!trimmed || LIST_MARKER_PATTERN.test(`\n${trimmed}`)) continue;
    const match = trimmed.match(MID_SENTENCE_DASH_PATTERN);
    if (!match) continue;
    const [, before, after] = match;
    // Rango numérico ("2024 - 2025", "10 - 20"): el dígito pegado a cada lado
    // del guion no es una concatenación de ideas, aunque el resto de la
    // oración tenga muchas palabras alrededor.
    if (/\d$/.test(before) || /^\d/.test(after)) continue;
    if (countWords(before) >= 3 && countWords(after) >= 3) {
      violations.push(trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed);
    }
  }
  return violations;
}

/**
 * Mismo problema que el guion, pedido explícito del usuario a continuación
 * (2026-09-16: "Tampoco debe usar ':', debe ser un texto narrativo fluido"):
 * fusionar dos ideas completas con dos puntos en una sola oración
 * ("Resultado: se creó correctamente") tampoco es narrativa fluida, aunque no
 * sea el patrón "Texto A - Texto B" original del skill `ui-component`.
 *
 * Mismo enfoque que `findDashConcatenationViolations` (oraciones separadas
 * igual, viñetas excluidas por `LIST_MARKER_PATTERN` — esto también exime la
 * etiqueta en negrita de una viñeta, ej. "- **Qué se mide:** la compra", que
 * es un elemento de lista estructurado, no una oración narrativa), pero el
 * umbral de palabras es distinto: acá NO se exige mínimo del lado "antes" de
 * los dos puntos (el caso real es una ETIQUETA CORTA — "Resultado:",
 * "Nota:" — fusionada con una explicación larga, no dos cláusulas de largo
 * similar como en el guion), solo que el lado "después" tenga 3+ palabras
 * (así "Precio: $50" no se marca — ahí los dos puntos separan una etiqueta
 * de un dato, no de una idea completa). Más dos exclusiones propias de los
 * dos puntos que el guion no necesita: horario/proporción ("14:30", "16:9"
 * — dígito pegado a ambos lados) y el separador de esquema de una URL
 * ("https://").
 */
const MID_SENTENCE_COLON_PATTERN = /^(.*\S):\s(\S.*)$/;

/** Devuelve la(s) oración(es) que concatenan dos ideas con dos puntos en un mismo string — vacío = cumple. */
export function findColonConcatenationViolations(text: string): string[] {
  const violations: string[] = [];
  for (const sentence of text.split(SENTENCE_SPLIT_PATTERN)) {
    const trimmed = sentence.trim();
    if (!trimmed || LIST_MARKER_PATTERN.test(`\n${trimmed}`)) continue;
    const match = trimmed.match(MID_SENTENCE_COLON_PATTERN);
    if (!match) continue;
    const [, before, after] = match;
    if (after.startsWith('//')) continue; // esquema de URL ("https://...")
    if (/\d$/.test(before) && /^\d/.test(after)) continue; // horario/proporción ("14:30", "16:9")
    // A diferencia del guion, acá NO se exige mínimo de palabras del lado
    // "antes" de los dos puntos — el caso real a atrapar es justo una
    // ETIQUETA CORTA ("Resultado:", "Nota:") fusionada con una explicación
    // larga (ej. el antipatrón real del prompt: "Resultado: el seguimiento
    // quedó creado..."), no dos clásulas de largo similar. Alcanza con que
    // el lado "después" sea una oración real (3+ palabras) — un valor corto
    // ("Precio: $50", "Estado: pendiente") no se marca, porque ahí los dos
    // puntos separan una etiqueta de un DATO, no de una idea completa.
    if (countWords(after) >= 3) {
      violations.push(trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed);
    }
  }
  return violations;
}

/** Mensaje fijo, NUNCA generado por IA — la garantía real de esta capa: si hasta la corrección falla, esto es lo único que puede llegar a ver el usuario, nunca jerga técnica cruda. */
export const PLAIN_LANGUAGE_FALLBACK_MESSAGE =
  'Terminé de procesar tu pedido, pero tuve un problema armando el resumen. Puedes revisar el resultado desde **Pendientes** o **Aprobación**.';

/** Recordatorio corto para `transformParams` — reinserta la regla justo antes de generar, después de todo el historial de la conversación (ahí es donde el modelo le da más peso), sin repetir toda la sección "Cómo hablarle al usuario" que ya vio en el system prompt. */
export const PLAIN_LANGUAGE_LAST_MILE_REMINDER =
  'Recordatorio antes de responder: tu respuesta tiene que estar en lenguaje simple (sin selectores, IDs técnicos, EventConfig, nombres de herramientas ni ningún término de la lista de "Cómo hablarle al usuario"), organizada con viñetas/numeración/párrafos (nunca un bloque de texto corrido), y en narrativa fluida, sin concatenar dos ideas con un guion, una raya o dos puntos en una misma oración (sepáralas en dos oraciones).';

// ---------------------------------------------------------------------------
// Capa 5 — exactitud factual contra el resultado real de browser_preview_event_config
// (ver comentario del módulo arriba). Comparte el mismo buffer/corrección/
// fallback que la capa 4 — no es un middleware nuevo, es una validación más
// que se suma al mismo bloque de texto ya bufereado.
// ---------------------------------------------------------------------------

/**
 * Frases que afirman que una validación/verificación tuvo éxito — heurística
 * de texto, nunca 100% infalible por sí sola, pero acotada por una
 * precondición estructural confiable: `findFalseSuccessClaim` solo se llama
 * cuando la ÚLTIMA llamada real a `browser_preview_event_config` de este
 * turno devolvió `passed: false` (ver `findLastToolResult`/`extractPassedFlag`
 * más abajo) — un texto que no habla de verificación/tracking casi nunca va
 * a matchear alguna de estas frases por casualidad.
 */
export const FALSE_SUCCESS_CLAIM_PATTERNS: RegExp[] = [
  /se registr[oó]\s+correctamente/i,
  /funciona\s+correctamente/i,
  /qued[oó]\s+verificad[oa]/i,
  /qued[oó]\s+confirmad[oa]/i,
  /(la\s+)?verificaci[oó]n[^.]{0,60}(encontr[oó]|confirm[oó])[^.]{0,40}correctamente/i,
  /pas[oó]\s+la\s+validaci[oó]n/i,
];

/** Devuelve las frases de "éxito" que encontró en `text` — vacío = cumple (o no aplica, ver precondición de arriba). */
export function findFalseSuccessClaim(text: string): string[] {
  const violations: string[] = [];
  for (const pattern of FALSE_SUCCESS_CLAIM_PATTERNS) {
    const match = text.match(pattern);
    if (match) violations.push(match[0]);
  }
  return violations;
}

/**
 * Busca en el prompt de ESTE turno (`params.prompt`, el historial completo
 * que `streamText` reconstruye en cada paso interno) el `output` de la
 * ÚLTIMA llamada real a `toolName` — las tools de este proyecto las ejecuta
 * nuestro propio backend (nunca el proveedor de IA), así que sus resultados
 * NUNCA aparecen como parte del stream del modelo en sí (`LanguageModelV4ToolResult`
 * de stream es "ejecutado por el proveedor", no aplica acá) — viven en
 * mensajes `role: 'tool'` dentro del prompt, agregados por el propio SDK
 * entre un paso y el siguiente.
 */
function findLastToolResult(prompt: readonly unknown[], toolName: string): unknown {
  let last: unknown;
  for (const message of prompt) {
    const msg = message as { role?: string; content?: unknown };
    if (msg.role !== 'tool' || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      const typedPart = part as { type?: string; toolName?: string; output?: unknown };
      if (typedPart.type !== 'tool-result' || typedPart.toolName !== toolName) continue;
      last = typedPart.output;
    }
  }
  return last;
}

/**
 * `output` de una tool result puede venir envuelto en 1-2 capas (shape
 * tipado de ai@7 `{type:'text'|'json', value}` + el envoltorio MCP
 * `{content:[{type:'text', text}]}` que arma `toolResult()` en
 * `src/mcp/server.ts`) — en vez de asumir la profundidad exacta, desenvuelve
 * con `stringifyToolResult` (ya sabe destapar ambas capas) y reintenta hasta
 * encontrar un objeto con `passed` boolean, tope 3 vueltas (defensa contra
 * un shape inesperado, nunca un loop infinito).
 */
export function extractPassedFlag(rawOutput: unknown): boolean | undefined {
  let current: unknown = rawOutput;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (current && typeof current === 'object' && typeof (current as { passed?: unknown }).passed === 'boolean') {
      return (current as { passed: boolean }).passed;
    }
    const text = stringifyToolResult(current);
    if (!text) return undefined;
    try {
      current = JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  return current && typeof current === 'object' && typeof (current as { passed?: unknown }).passed === 'boolean'
    ? (current as { passed: boolean }).passed
    : undefined;
}

function buildCorrectionPrompt(draft: string, violations: string[], falseSuccessClaim: boolean): string {
  const factualNote = falseSuccessClaim
    ? ' IMPORTANTE: tu respuesta anterior afirmó que la verificación funcionó/se registró correctamente, pero la última llamada real a browser_preview_event_config de este turno devolvió passed: false — eso NO pasó. La corrección tiene que decir honestamente que no se pudo confirmar (nunca inventar que sí), no solo evitar repetir la misma frase.'
    : '';
  return `Tu respuesta anterior violó "Cómo hablarle al usuario" — problemas encontrados: ${violations.map((v) => `"${v}"`).join(', ')}.${factualNote} Reescríbela desde cero, en lenguaje simple, sin ningún término técnico, organizada con viñetas/numeración/párrafos según corresponda. Devuelve SOLO la respuesta corregida, nada más.\n\nTu respuesta anterior fue:\n"${draft}"`;
}

/** Concatena las partes `type: 'text'` de un `LanguageModelV4GenerateResult.content`. */
function extractGeneratedText(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
}

/**
 * Capa 4: bufferea cada bloque de texto (`text-start`...`text-end`, por `id`)
 * en vez de reenviarlo en vivo — necesario para poder reemplazarlo antes de
 * que llegue al usuario. Todo lo demás (tool-call, tool-result, reasoning,
 * error, finish, etc.) se reenvía sin tocar. `transformParams` agrega el
 * recordatorio de lenguaje simple al final del prompt en cada llamada (ver
 * PLAIN_LANGUAGE_LAST_MILE_REMINDER) — sin costo extra, es parte de la misma
 * llamada, no una llamada nueva.
 */
export function buildPlainLanguageGuardrailMiddleware(): LanguageModelMiddleware {
  return {
    transformParams: async ({ params }) => ({
      ...params,
      prompt: [...params.prompt, { role: 'user', content: [{ type: 'text', text: PLAIN_LANGUAGE_LAST_MILE_REMINDER }] }],
    }),
    wrapStream: async ({ doStream, model, params }) => {
      type ModelStream = Awaited<ReturnType<typeof doStream>>['stream'];
      type ModelStreamPart = ModelStream extends ReadableStream<infer P> ? P : never;

      const result = await doStream();
      const source = result.stream;
      const reader = source.getReader();
      const log = guardrailLog();

      // Capa 5: si la ÚLTIMA llamada real a browser_preview_event_config de
      // este turno falló, cualquier bloque de texto que afirme éxito viola
      // la regla — calculado UNA vez acá (no cambia durante el streaming).
      const lastPreviewOutput = findLastToolResult(params.prompt, 'browser_preview_event_config');
      const lastPreviewPassed = lastPreviewOutput === undefined ? undefined : extractPassedFlag(lastPreviewOutput);

      // Buffers de texto en curso, por `id` — un turno normal tiene un solo
      // bloque, pero el modelo técnicamente puede abrir más de uno.
      const textBuffers = new Map<string, string>();

      async function correctedTextParts(id: string, draft: string, violations: string[]): Promise<ModelStreamPart[]> {
        log.warn({ event: 'output.plain_language_violation', violations }, 'La respuesta del modelo violó la regla de lenguaje simple; intentando corregir');
        try {
          // `model.doGenerate(...)` directo (no el `doGenerate` que llega en
          // `wrapStream`, que es un closure sin argumentos atado a los
          // params ORIGINALES) — es lo único que permite mandar un prompt
          // distinto para esta llamada de corrección puntual. `toolChoice:
          // 'none'` (sin `tools`) es deliberado: esta llamada corrige SOLO
          // la redacción de una respuesta ya terminada — nunca debe poder
          // llamar una tool de nuevo y mutar GTM otra vez.
          const correctionResult = await model.doGenerate({
            ...params,
            tools: undefined,
            toolChoice: { type: 'none' },
            prompt: [
              ...params.prompt,
              { role: 'assistant', content: [{ type: 'text', text: draft }] },
              { role: 'user', content: [{ type: 'text', text: buildCorrectionPrompt(draft, violations, lastPreviewPassed === false) }] },
            ],
          } as Parameters<typeof model.doGenerate>[0]);
          const corrected = extractGeneratedText(correctionResult.content as { type: string; text?: string }[]);
          const correctedViolations = [
            ...findPlainLanguageViolations(corrected),
            ...findFormatViolations(corrected),
            ...findDashConcatenationViolations(corrected),
            ...findColonConcatenationViolations(corrected),
            ...(lastPreviewPassed === false ? findFalseSuccessClaim(corrected) : []),
          ];
          if (correctedViolations.length === 0 && corrected.trim()) {
            log.info({ event: 'output.plain_language_corrected' }, 'La corrección de lenguaje simple tuvo éxito');
            return [
              { type: 'text-start', id },
              { type: 'text-delta', id, delta: corrected },
              { type: 'text-end', id },
            ] as ModelStreamPart[];
          }
          log.error(
            { event: 'output.plain_language_correction_failed', violations: correctedViolations },
            'La corrección de lenguaje simple también violó la regla; usando el mensaje de respaldo'
          );
        } catch (error) {
          log.error({ event: 'output.plain_language_correction_error', err: error }, 'Falló la llamada de corrección de lenguaje simple; usando el mensaje de respaldo');
        }
        return [
          { type: 'text-start', id },
          { type: 'text-delta', id, delta: PLAIN_LANGUAGE_FALLBACK_MESSAGE },
          { type: 'text-end', id },
        ] as ModelStreamPart[];
      }

      const transformed = new ReadableStream<ModelStreamPart>({
        async pull(controller) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || value === undefined) {
              controller.close();
              return;
            }
            if (value.type === 'text-start') {
              textBuffers.set(value.id, '');
              continue;
            }
            if (value.type === 'text-delta') {
              const raw = value as { id: string; delta?: unknown };
              const delta = typeof raw.delta === 'string' ? raw.delta : '';
              textBuffers.set(value.id, (textBuffers.get(value.id) ?? '') + delta);
              continue;
            }
            if (value.type === 'text-end') {
              const draft = textBuffers.get(value.id) ?? '';
              textBuffers.delete(value.id);
              const violations = [
                ...findPlainLanguageViolations(draft),
                ...findFormatViolations(draft),
                ...findDashConcatenationViolations(draft),
                ...findColonConcatenationViolations(draft),
                ...(lastPreviewPassed === false ? findFalseSuccessClaim(draft) : []),
              ];
              if (violations.length === 0) {
                controller.enqueue({ type: 'text-start', id: value.id } as ModelStreamPart);
                controller.enqueue({ type: 'text-delta', id: value.id, delta: draft } as ModelStreamPart);
                controller.enqueue(value);
                return;
              }
              const parts = await correctedTextParts(value.id, draft, violations);
              for (const part of parts) controller.enqueue(part);
              return;
            }
            // Cualquier otra parte (tool-call, tool-result, reasoning, error, finish, etc.) se reenvía sin tocar.
            controller.enqueue(value);
            return;
          }
        },
      });

      return { ...result, stream: transformed };
    },
  };
}
