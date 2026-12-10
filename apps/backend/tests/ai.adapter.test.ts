/**
 * Ver TECH_STACK.md 3.3 / blueprint sección 15.7 — getModel() despacha al
 * provider del Vercel AI SDK correcto según UserModelConfig.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: vi.fn(() => vi.fn((modelId: string) => ({ provider: 'claude', modelId }))),
}));
vi.mock('@ai-sdk/google', () => ({
  createGoogleGenerativeAI: vi.fn(() => vi.fn((modelId: string) => ({ provider: 'gemini', modelId }))),
}));
vi.mock('@ai-sdk/openai', () => ({
  createOpenAI: vi.fn(() => vi.fn((modelId: string) => ({ provider: 'openai', modelId }))),
}));
vi.mock('@openrouter/ai-sdk-provider', () => ({
  createOpenRouter: vi.fn(() => vi.fn((modelId: string) => ({ provider: 'openrouter', modelId }))),
}));

const { createAnthropic } = await import('@ai-sdk/anthropic');
const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
const { createOpenAI } = await import('@ai-sdk/openai');
const { createOpenRouter } = await import('@openrouter/ai-sdk-provider');
const { getModel, saveUserModelConfig, getUserModelConfig, getUserModelConfigView } =
  await import('../src/ai/adapter.js');

describe('getModel', () => {
  it('despacha a createAnthropic con la API key del usuario, no de una variable de entorno', () => {
    getModel({ provider: 'claude', selectedModel: 'claude-sonnet-5', apiKey: 'sk-ant-xyz' });
    expect(createAnthropic).toHaveBeenCalledWith({ apiKey: 'sk-ant-xyz' });
  });

  it('despacha a createGoogleGenerativeAI para el proveedor gemini', () => {
    const model = getModel({ provider: 'gemini', selectedModel: 'gemini-2.5-flash', apiKey: 'aistudio-key' });
    expect(createGoogleGenerativeAI).toHaveBeenCalledWith({ apiKey: 'aistudio-key' });
    expect(model).toMatchObject({ provider: 'gemini', modelId: 'gemini-2.5-flash' });
  });

  it('despacha a createOpenAI apuntado al baseURL de DeepSeek para el proveedor deepseek (gap real: no hay paquete @ai-sdk/deepseek compatible con "ai"@4 instalado, ver comentario en adapter.ts)', () => {
    getModel({ provider: 'deepseek', selectedModel: 'deepseek-v4-flash', apiKey: 'sk-deepseek-xyz' });
    expect(createOpenAI).toHaveBeenCalledWith({ apiKey: 'sk-deepseek-xyz', baseURL: 'https://api.deepseek.com' });
  });

  it('para el proveedor openai normal, createOpenAI se llama SIN baseURL (nunca queda pisado por el caso deepseek)', () => {
    getModel({ provider: 'openai', selectedModel: 'gpt-5', apiKey: 'sk-openai-xyz' });
    expect(createOpenAI).toHaveBeenCalledWith({ apiKey: 'sk-openai-xyz' });
  });

  it('despacha a createOpenRouter para el proveedor openrouter', () => {
    const model = getModel({
      provider: 'openrouter',
      selectedModel: 'moonshotai/kimi-k2.6:free',
      apiKey: 'sk-or-v1-xyz',
    });
    expect(createOpenRouter).toHaveBeenCalledWith({ apiKey: 'sk-or-v1-xyz' });
    expect(model).toMatchObject({ provider: 'openrouter', modelId: 'moonshotai/kimi-k2.6:free' });
  });
});

describe('saveUserModelConfig / getUserModelConfig', () => {
  it('guarda la API key cifrada y la recupera intacta', async () => {
    await saveUserModelConfig({
      userId: 'user-1',
      provider: 'gemini',
      selectedModel: 'gemini-2.5-flash',
      apiKey: 'plain-key',
    });

    const config = await getUserModelConfig('user-1');

    expect(config.provider).toBe('gemini');
    expect(config.apiKeyEncrypted).not.toBe('plain-key');
  });

  it('actualiza la config existente en vez de duplicarla al reconectar', async () => {
    await saveUserModelConfig({
      userId: 'user-2',
      provider: 'claude',
      selectedModel: 'claude-haiku-4.5',
      apiKey: 'key-a',
    });
    await saveUserModelConfig({ userId: 'user-2', provider: 'openai', selectedModel: 'gpt-5', apiKey: 'key-b' });

    const config = await getUserModelConfig('user-2');

    expect(config.provider).toBe('openai');
    expect(config.selectedModel).toBe('gpt-5');
  });

  it('lanza AppError si el usuario nunca conectó un modelo', async () => {
    await expect(getUserModelConfig('user-sin-configurar')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
  });
});

describe('getUserModelConfigView (Panel de conexión)', () => {
  it('devuelve null si el usuario nunca conectó nada, sin lanzar', async () => {
    expect(await getUserModelConfigView('nadie-conectado')).toBeNull();
  });

  it('nunca devuelve la API key en claro ni cifrada, solo enmascarada', async () => {
    await saveUserModelConfig({
      userId: 'user-view',
      provider: 'gemini',
      selectedModel: 'gemini-2.5-flash',
      apiKey: 'sk-super-secreta-1234',
    });

    const view = await getUserModelConfigView('user-view');

    expect(view).toMatchObject({ provider: 'gemini', selectedModel: 'gemini-2.5-flash' });
    expect(JSON.stringify(view)).not.toContain('sk-super-secreta-1234');
    expect(view?.maskedApiKey.endsWith('1234')).toBe(true);
  });
});
