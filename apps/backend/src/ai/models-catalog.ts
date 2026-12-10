/**
 * Lista de modelos disponibles por proveedor, consultada en vivo con la
 * propia API key del usuario — ver ARCHITECTURE.md
 * sección 15.2. Usada por el Panel de conexión (① en REQUIREMENTS.md) antes
 * de guardar la selección (`saveUserModelConfig`, ver adapter.ts).
 *
 * Nota sobre `@anthropic-ai/sdk`: la versión instalada (0.30.x, pinneada en
 * package.json) es anterior a que el SDK expusiera un recurso `models`
 * tipado — se usa el escape hatch de bajo nivel `client.get(path)` contra
 * `GET /v1/models`, documentado establemente por Anthropic, en vez de subir
 * la versión del SDK sin que se pida explícitamente.
 *
 * `recommended` es una heurística por patrón de nombre (ver ejemplo de
 * Claude: se recomienda el modelo de gama
 * media, ni el más capaz ni el más económico) — no viene de la API de
 * ningún proveedor. Conviene revisarla una vez que haya API keys reales
 * conectadas y se vean los catálogos vigentes de verdad.
 */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { GoogleGenAI } from '@google/genai';
import type { AiProvider } from './adapter.js';
import { AppError } from '../lib/errors.js';

export interface ModelOption {
  id: string;
  displayName: string;
  recommended: boolean;
}

interface RawAnthropicModelsResponse {
  data: Array<{ id: string; display_name?: string }>;
}

async function fetchClaudeModels(apiKey: string): Promise<ModelOption[]> {
  const client = new Anthropic({ apiKey });
  const response = await client.get<never, RawAnthropicModelsResponse>('/v1/models');
  return response.data.map((model) => ({
    id: model.id,
    displayName: model.display_name ?? model.id,
    recommended: /sonnet/i.test(model.id),
  }));
}

async function fetchGeminiModels(apiKey: string): Promise<ModelOption[]> {
  const client = new GoogleGenAI({ apiKey });
  const pager = await client.models.list();
  const options: ModelOption[] = [];
  for await (const model of pager) {
    const id = (model.name ?? '').replace(/^models\//, '');
    if (!id || !/gemini/i.test(id)) continue;
    options.push({
      id,
      displayName: model.displayName ?? id,
      // Se setea abajo tras ver el catálogo entero (el `recommended` no puede
      // decidirse por entrada: depende de si existe una variante lite).
      recommended: false,
    });
  }
  // Heurística `recommended` para Gemini (ajustada en la Fase 5): con una API key de tier free, la cuota de requests por día de
  // los *flash-lite* es órdenes de magnitud mayor a la de los *flash* (el
  // bloqueo real que se vio en el E2E fue ~20 RPD en gemini-2.5-flash
  // gratis), y este panel se usa BYOK — el recomendado tiene que ser el
  // modelo que aguante el uso real, no el más capaz. Sin lite en el catálogo
  // cae a flash; cualquier otra variante (pro, vision…) queda en
  // no-recomendado.
  const recommendedId =
    options.find((o) => /flash/i.test(o.id) && /lite/i.test(o.id))?.id ??
    options.find((o) => /flash/i.test(o.id))?.id;
  return options.map((o) => (o.id === recommendedId ? { ...o, recommended: true } : o));
}

async function fetchOpenAiModels(apiKey: string): Promise<ModelOption[]> {
  const client = new OpenAI({ apiKey });
  const page = await client.models.list();
  return page.data
    .filter((model) => /^(gpt-|o[0-9])/i.test(model.id))
    .map((model) => ({
      id: model.id,
      displayName: model.id,
      recommended: /^(gpt-|o[0-9])/i.test(model.id) && !/mini|nano/i.test(model.id),
    }));
}

/** DeepSeek expone una API compatible con OpenAI (mismo shape de `GET /models`) — se reusa el SDK `openai` apuntado a su `baseURL` en vez de sumar una dependencia nueva solo para listar modelos. */
async function fetchDeepseekModels(apiKey: string): Promise<ModelOption[]> {
  const client = new OpenAI({ apiKey, baseURL: 'https://api.deepseek.com' });
  const page = await client.models.list();
  return page.data.map((model) => ({
    id: model.id,
    displayName: model.id,
    // El id real de DeepSeek es `deepseek-chat`/`deepseek-reasoner`, así que la
    // heurística de `flash` nunca marcaba ninguno (auditoría 2026-09-19): se suma
    // el id conversacional real.
    recommended: (/flash/i.test(model.id) && !/vision/i.test(model.id)) || /^deepseek-chat$/i.test(model.id),
  }));
}

/**
 * OpenRouter enruta +300 modelos. A diferencia de los otros proveedores, el
 * catálogo de OpenRouter cambia con frecuencia (modelos aparecen/desaparecen,
 * tiers gratuitos rotan), así que no se mantiene una allow-list hardcodeada.
 * En su lugar, se filtra en vivo el catálogo completo devuelto por la API —
 * la key del usuario se valida implícitamente con la misma llamada (si es
 * inválida, esto tira antes de llegar al filtro).
 *
 * Para quedarnos con los MEJORES gratuitos (no con los ~20 que suelen haber,
 * muchos inútiles para QA de GTM) se aplica un filtro estricto:
 * - Solo terminan en `:free`.
 * - Contexto mínimo 64K tokens (configuraciones GTM + HTML/JS consumen rápido).
 * - Se descartan variantes de entrada (`mini`/`nano`/`xs`/`small`/`tiny`),
 *   modelos multimodales VL, especializados por dominio (finanzas/salud),
 *   clasificadores/safety y pesos cuantizados (q4/awq/gguf…).
 * - Se descartan modelos con parámetros explícitos menores a 10B (ej. 2.6B).
 * - Cap de 10 modelos, ORDENADOS por un score compuesto de calidad, no por
 *   contexto pelado — el `recommended` sale de ese score. Razonamiento:
 *   para el bucle de QA (decenas de turnos de tool-calling sobre la página
 *   del cliente) importa más que el modelo sea grande/robusto siguiendo
 *   instrucciones que tener 800K más de contexto; el contexto se puntúa
 *   sublinealmente (satura) y los parámetros + familia del modelo pesan.
 */
const MIN_FREE_CONTEXT = 64_000;
const MIN_FREE_PARAMS_B = 10;
const MAX_FREE_MODELS = 10;
interface RawOpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
}

interface RawOpenRouterModelsResponse {
  data: RawOpenRouterModel[];
}

/** Patrones de variantes que no son el modelo "serio" de su familia (entradas de gama, vision, dominio, classifier). */
const NOISE_MODEL_PATTERNS = [
  /(?:^|-)(?:nano|mini|xs|small|tiny)(?:[.-]|$)/i,
  /(?:^|-)vl(?:[.-]|$)/i,
  /(?:^|-)sante(?:[.-]|$)/i,
  /(?:^|-)fin(?:[.-]|$)/i,
  /content-safety|moderation|judge|guard|rerank|embed/i,
  /(?:^|[._-])q[234568](?:[._-]|$)|awq|gguf|fp8/i,
];

/** Bonus por familia conocido por seguir tools con consistencia en flujos largos. Fuera de estas, 0 (no penaliza). */
const FAMILY_BONUS: Array<[RegExp, number]> = [
  [/nemotron|qwen|llama|gpt-oss/i, 2],
  [/gemma|mistral|phi/i, 1],
];

/** Cantidad de parámetros en B si el ID la declara explícitamente (ej. `-550b-a55b`, `-2.6b`), sino `undefined`. */
function explicitParamsB(id: string): number | undefined {
  const match = id.replace(':free', '').match(/(\d+(?:\.\d+)?)b/);
  return match ? Number(match[1]) : undefined;
}

function isNoiseModel(id: string): boolean {
  const rest = id.replace(':free', '');
  if (NOISE_MODEL_PATTERNS.some((re) => re.test(rest))) return true;
  const paramsB = explicitParamsB(rest);
  return paramsB !== undefined && paramsB < MIN_FREE_PARAMS_B;
}

/** Puntuación sublineal de contexto: 64K≈6, 262K≈8, 1M≈10 — importa, pero más contexto no duplica capacidad. */
function contextScore(contextLength: number): number {
  return Math.log2(1 + contextLength / 1024);
}

/** Parámetros declarados (MoE cuenta el total), con techo: 31B→0.31, 120B→1.2, 550B→5.5. Quien no los declara suma 0. */
function paramsScore(paramsB: number | undefined): number {
  if (paramsB === undefined) return 0;
  return Math.min(paramsB, 600) / 100;
}

function qualityScore(id: string, contextLength: number, paramsB: number | undefined): number {
  const rest = id.replace(':free', '');
  const family = FAMILY_BONUS.find(([re]) => re.test(rest))?.[1] ?? 0;
  return contextScore(contextLength) + paramsScore(paramsB) + family;
}

/** Timeout de los listados de modelos: nunca colgar el endpoint del chat. */
const MODELS_FETCH_TIMEOUT_MS = 10_000;

async function fetchOpenRouterModels(apiKey: string): Promise<ModelOption[]> {
  const response = await fetch('https://openrouter.ai/api/v1/models', {
    headers: { Authorization: `Bearer ${apiKey}` },
    // Sin timeout, el endpoint de modelos podía colgarse indefinidamente si el
    // proveedor no respondía (auditoría 2026-09-19).
    signal: AbortSignal.timeout(MODELS_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`OpenRouter devolvió ${response.status} al listar modelos`);
  }
  const body = (await response.json()) as RawOpenRouterModelsResponse;

  const freeModels = body.data
    .filter((m) => m.id.endsWith(':free'))
    .map((m) => ({
      id: m.id,
      displayName: m.name ?? m.id.replace(':free', '').split('/').pop() ?? m.id,
      contextLength: m.context_length ?? 0,
    }))
    .filter((m) => m.contextLength >= MIN_FREE_CONTEXT)
    .filter((m) => !isNoiseModel(m.id));

  const ranked = freeModels
    .map((m) => ({
      ...m,
      score: qualityScore(m.id, m.contextLength, explicitParamsB(m.id)),
    }))
    .sort((a, b) => b.score - a.score || b.contextLength - a.contextLength || a.id.localeCompare(b.id))
    .slice(0, MAX_FREE_MODELS);

  const recommendedId = ranked[0]?.id;

  return ranked.map((m) => ({
    id: m.id,
    displayName: m.displayName,
    recommended: m.id === recommendedId,
  }));
}

export async function fetchAvailableModels(provider: AiProvider, apiKey: string): Promise<ModelOption[]> {
  try {
    switch (provider) {
      case 'claude':
        return await fetchClaudeModels(apiKey);
      case 'gemini':
        return await fetchGeminiModels(apiKey);
      case 'openai':
        return await fetchOpenAiModels(apiKey);
      case 'deepseek':
        return await fetchDeepseekModels(apiKey);
      case 'openrouter':
        return await fetchOpenRouterModels(apiKey);
      case 'chatgpt':
        // La suscripción no usa API key: sus modelos se piden en /api/chatgpt/models.
        throw new AppError('VALIDATION_ERROR', 'ChatGPT se conecta con tu cuenta, no con una API key.');
      default: {
        const exhaustiveCheck: never = provider;
        throw new AppError('CONFIG_ERROR', `Proveedor de IA desconocido: ${String(exhaustiveCheck)}`);
      }
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('EXTERNAL_SERVICE_ERROR', `No se pudo obtener la lista de modelos de "${provider}". Revisa la API key e inténtalo nuevamente.`, {
      cause: error,
    });
  }
}
