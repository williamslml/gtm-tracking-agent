/**
 * Capa de adaptador de modelos de IA vía Vercel AI SDK.
 * Ver ARCHITECTURE.md y TECH_STACK.md — getModel() resuelve el
 * proveedor (claude/gemini/openai/deepseek) según UserModelConfig del usuario
 * (ver DATABASE.md, tabla user_model_config).
 * Nota: experimental_createMCPClient (ahora en el paquete separado
 * @ai-sdk/mcp, ver mcp-client.ts) sigue marcado como experimental por
 * Vercel — fijar versión en producción.
 *
 * La API key de cada usuario se pasa explícitamente al provider (nunca
 * vía variable de entorno): es propia de cada usuario, no una credencial
 * centralizada — ver SECURITY.md 15.4/15.5, distinta capa que las
 * credenciales de GTM de `gtm/client.ts`.
 */
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { defaultSettingsMiddleware, wrapLanguageModel, type LanguageModel } from 'ai';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { userModelConfig } from '../db/schema.js';
import { decrypt, encrypt, maskApiKey } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { isDesktopAuthEnabled } from '../lib/desktop-auth.js';
import { chatGpt, CHATGPT_API_URL } from './chatgpt.js';

/** `chatgpt` usa la suscripción de la persona (solo escritorio), no una API key. */
export type AiProvider = 'claude' | 'gemini' | 'openai' | 'deepseek' | 'openrouter' | 'chatgpt';

export interface UserModelConfig {
  userId: string;
  provider: AiProvider;
  selectedModel: string;
  apiKeyEncrypted: string;
  connectedAt: Date;
  updatedAt: Date;
}

/** Resuelve el LanguageModel del AI SDK a partir de proveedor + API key ya en claro. */
export function getModel(config: { provider: AiProvider; selectedModel: string; apiKey: string }): LanguageModel {
  switch (config.provider) {
    case 'claude':
      return createAnthropic({ apiKey: config.apiKey })(config.selectedModel);
    case 'gemini':
      return createGoogleGenerativeAI({ apiKey: config.apiKey })(config.selectedModel);
    case 'openai':
      return createOpenAI({ apiKey: config.apiKey })(config.selectedModel);
    case 'deepseek':
      // Ya existe @ai-sdk/deepseek (spec compatible con "ai"@^7 tras este
      // bump), pero cambiar a un paquete dedicado es una migración aparte
      // (superficie/comportamiento nuevo a testear), no parte de este bump
      // de versiones — fuera de alcance acá. La API de DeepSeek es
      // compatible con la de OpenAI (mismo formato, tool calling incluido)
      // — se sigue reusando createOpenAI apuntado a su baseURL.
      return createOpenAI({ apiKey: config.apiKey, baseURL: 'https://api.deepseek.com' })(config.selectedModel);
    case 'openrouter':
      // Acotado a 3 modelos gratuitos puntuales (Kimi K2.6, Llama 4 Maverick,
      // Qwen 3.6 Plus) — ver models-catalog.ts para el filtro real, acá solo
      // se genera con lo que el usuario ya eligió de esa lista acotada.
      return createOpenRouter({ apiKey: config.apiKey })(config.selectedModel);
    case 'chatgpt':
      // Aquí `apiKey` es el token de acceso. El plan exige no almacenar las respuestas.
      return wrapLanguageModel({
        model: createOpenAI({ apiKey: config.apiKey, baseURL: CHATGPT_API_URL }).responses(config.selectedModel),
        middleware: defaultSettingsMiddleware({ settings: { providerOptions: { openai: { store: false } } } }),
      });
    default: {
      const exhaustiveCheck: never = config.provider;
      throw new AppError('CONFIG_ERROR', `Proveedor de IA desconocido: ${String(exhaustiveCheck)}`);
    }
  }
}

export async function saveUserModelConfig(input: {
  userId: string;
  provider: AiProvider;
  selectedModel: string;
  apiKey: string;
}): Promise<void> {
  const now = new Date();
  const apiKeyEncrypted = encrypt(input.apiKey);
  await db
    .insert(userModelConfig)
    .values({
      userId: input.userId,
      provider: input.provider,
      selectedModel: input.selectedModel,
      apiKeyEncrypted,
      connectedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: userModelConfig.userId,
      set: { provider: input.provider, selectedModel: input.selectedModel, apiKeyEncrypted, updatedAt: now },
    });
}

export async function getUserModelConfig(userId: string): Promise<UserModelConfig> {
  const [row] = await db.select().from(userModelConfig).where(eq(userModelConfig.userId, userId));
  if (!row) {
    throw new AppError('CONFIG_ERROR', `Todavía no hay un modelo de IA conectado para el usuario "${userId}". Conéctalo en Ajustes.`);
  }
  return row as UserModelConfig;
}

/**
 * Combina getUserModelConfig + getModel — el camino que usa el chat en Fase
 * 2+. Devuelve también el proveedor real (el mismo de la config, que es el
 * que dicta `getModel`) porque hay piezas del loop de chat que dependen de
 * él — el prompt caching de Anthropic (cacheControl ephemeral) no aplica a
 * los demás proveedores, que o cachean solos o ignoran las opciones.
 */
export async function getModelForUser(userId: string): Promise<{ model: LanguageModel; provider: AiProvider }> {
  const config = await getUserModelConfig(userId);
  if (config.provider === 'chatgpt' && !isDesktopAuthEnabled()) {
    throw new AppError('CONFIG_ERROR', 'La suscripción de ChatGPT solo se puede usar en la aplicación de escritorio.');
  }
  return {
    model: getModel({
      provider: config.provider,
      selectedModel: config.selectedModel,
      apiKey: config.provider === 'chatgpt' ? await chatGpt.accessToken(userId) : decrypt(config.apiKeyEncrypted),
    }),
    provider: config.provider,
  };
}

export interface UserModelConfigView {
  provider: AiProvider;
  selectedModel: string;
  maskedApiKey: string;
  connectedAt: Date;
  updatedAt: Date;
}

/**
 * Para el Panel de conexión (① en REQUIREMENTS.md) — nunca devuelve la API
 * key en claro, ni siquiera cifrada (`sk-ant-••••1234`, ver SECURITY.md 15.4).
 * Devuelve `null` en vez de lanzar si el usuario todavía no conectó nada —
 * a diferencia de getUserModelConfig, que sí es el camino "esto es
 * obligatorio" que usa getModelForUser.
 */
export async function getUserModelConfigView(userId: string): Promise<UserModelConfigView | null> {
  const [row] = await db.select().from(userModelConfig).where(eq(userModelConfig.userId, userId));
  if (!row) return null;
  return {
    provider: row.provider as AiProvider,
    selectedModel: row.selectedModel,
    maskedApiKey: row.provider === 'chatgpt' ? 'Tu suscripción' : maskApiKey(decrypt(row.apiKeyEncrypted)),
    connectedAt: row.connectedAt,
    updatedAt: row.updatedAt,
  };
}
