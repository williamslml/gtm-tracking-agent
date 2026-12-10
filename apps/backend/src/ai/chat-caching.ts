/**
 * Prompt caching explícito del chat: breakpoints sobre el system, las tools y el historial según el proveedor.
 */
import { type ModelMessage, type SystemModelMessage, type ToolSet } from 'ai';
import { type AiProvider } from './adapter.js';

/**
 * Prompt caching explícito (opción elegida tras medir el costo real del loop
 * de chat — ver la sesión de "costo del prompt", y re-auditado 2026-09-15 al
 * investigar robustez de guardrails): el system + el bloque de tools son los
 * únicos dos bloques ESTABLES del request — se reenvían idénticos en cada
 * paso del loop multi-step (`stopWhen: stepCountIs(8)`, hasta 8 llamadas por
 * turno) y en cada turno, mientras el historial de mensajes crece.
 * `cacheControl: { type: 'ephemeral' }` guarda esos prefijos 5 minutos (TTL
 * por defecto) y los reenvíos se facturan como cache read.
 *
 * Un breakpoint por bloque, no uno por entidad:
 * - system: el prompt cambia entre turnos pero no entre pasos, así que se
 *   cachea igual.
 * - tools: `cacheControl` SOLO en la última tool del set — el provider cachea
 *   todo el prefijo hasta el breakpoint, no hay que marcarlas todas. Algo
 *   clave por el diseño de Anthropic: su `CacheControlValidator` corta en
 *   `MAX_CACHE_BREAKPOINTS = 4`, y marcar cada tool sería 36 breakpoints.
 *
 * Por proveedor (auditado contra la documentación pública de cada uno,
 * 2026-09-15 — la BYOK de SECURITY.md 15.4/15.5 hace que este costo lo pague
 * la cuenta real de cada organización, nunca un budget compartido):
 * - `claude` (Anthropic directo) y `openrouter`: NO cachean solos — necesitan
 *   estos breakpoints explícitos vía `providerOptions`. OpenRouter soporta el
 *   mismo shape bajo la key `openrouter` en vez de `anthropic` (ver
 *   `@openrouter/ai-sdk-provider`), y lo traduce al mecanismo nativo del
 *   modelo real enrutado (Anthropic/Google/Qwen/DeepSeek-V3.2) cuando ese
 *   modelo lo soporta; si el modelo enrutado no soporta caching, OpenRouter
 *   ignora la opción (namespaced bajo su propia key, nunca llega a otro
 *   proveedor) — no hay downside en mandarla siempre.
 * - `openai` y `deepseek`: cachean automáticamente sin ninguna opción del
 *   cliente (prefijo ≥1024 tokens en OpenAI, cualquier prefijo ≥64 tokens en
 *   DeepSeek) — mandarles `providerOptions.anthropic` serían opciones muertas
 *   que ese SDK ni lee.
 * - `gemini`: cachea automático ("implicit caching") desde Gemini 2.5, sin
 *   código — pero solo en modelos 2.5+ con ≥1024/2048 tokens de prompt; un
 *   usuario que elija un Gemini pre-2.5 del catálogo dinámico no tiene
 *   ninguna caché, y no hay forma de forzarla desde acá (es enteramente del
 *   lado del proveedor).
 */
type CacheBreakpoint =
  | { anthropic: { cacheControl: { type: 'ephemeral' } } }
  | { openrouter: { cacheControl: { type: 'ephemeral' } } };

function cacheBreakpointFor(provider: AiProvider): CacheBreakpoint | undefined {
  if (provider === 'claude') return { anthropic: { cacheControl: { type: 'ephemeral' as const } } };
  if (provider === 'openrouter') return { openrouter: { cacheControl: { type: 'ephemeral' as const } } };
  return undefined;
}

/**
 * Segundo breakpoint sobre el historial (Fase 5): hasta
 * apenas se cacheaban system + tools (estables entre pasos), pero toda la
 * conversación previa se reenvía como tokens nuevos en CADA paso del turno
 * (el loop multi-step vuelve a mandar messages+tool outputs en cada request) —
 * con un turno de 6-8 pasos, esa historia se paga N veces. Cacheando el ÚLTIMO
 * mensaje `role: 'user'` del input, el prefijo completo hasta ese mensaje se
 * cachea de una vez por turno y los pasos 2..N del mismo turno lo leen como
 * cache read (el prefijo es byte-idéntico entre pasos: el marker vive dentro
 * de `input.messages`, que no cambia; los tool outputs se agregan DESPUÉS del
 * marker). Entre turnos el marker se mueve (el último user message nuevo), así
 * que el prefijo creciente se re-escribe una vez por turno — el scoring es
 * favorable: write ≈1.25×input vs. re-sendear la historia N veces como input.
 *
 * Sigue la regla de `MAX_CACHE_BREAKPOINTS` de Anthropic (=4): con system (1)
 * + tools (1) + este mensaje (1) quedamos en 3, dentro del límite.
 */
function applyMessageHistoryCaching(messages: ModelMessage[], breakpoint: CacheBreakpoint): ModelMessage[] {
  const lastUserIndex = messages
    .map((m) => m.role)
    .lastIndexOf('user');
  if (lastUserIndex === -1) return messages;
  return messages.map((message, index) => {
    if (index !== lastUserIndex || message.role !== 'user') return message;
    return { ...message, providerOptions: { ...message.providerOptions, ...breakpoint } };
  });
}

export function applyPromptCaching(
  systemText: string,
  tools: ToolSet,
  provider: AiProvider,
  messages: ModelMessage[]
): { system: string | SystemModelMessage; tools: ToolSet; messages: ModelMessage[] } {
  const breakpoint = cacheBreakpointFor(provider);
  if (!breakpoint) return { system: systemText, tools, messages };
  const entries = Object.entries(tools);
  const cachedTools: ToolSet = Object.fromEntries(
    entries.map(([name, tool], index) =>
      index === entries.length - 1
        ? [name, { ...tool, providerOptions: { ...tool.providerOptions, ...breakpoint } }]
        : [name, tool]
    )
  );
  return {
    system: { role: 'system', content: systemText, providerOptions: breakpoint },
    tools: cachedTools,
    messages: applyMessageHistoryCaching(messages, breakpoint),
  };
}
