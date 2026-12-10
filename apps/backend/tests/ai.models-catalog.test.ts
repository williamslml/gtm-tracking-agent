/**
 * La lista de modelos se consulta en
 * vivo con la propia API key del usuario. Se mockean los 3 SDKs (mismo
 * criterio que tests/ai.adapter.test.ts) — nunca se llama a una API real.
 * `recommended` es una heurística por nombre, documentada en
 * src/ai/models-catalog.ts — se testea contra el ejemplo concreto de
 * (Sonnet recomendado, ni Opus ni Haiku).
 */
import { describe, it, expect, vi } from 'vitest';

const anthropicGet = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn().mockImplementation(function () {
    return { get: anthropicGet };
  }),
}));

const openaiModelsList = vi.fn();
vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(function () {
    return { models: { list: openaiModelsList } };
  }),
}));

const genaiModelsList = vi.fn();
vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn().mockImplementation(function () {
    return { models: { list: genaiModelsList } };
  }),
}));

const { default: OpenAI } = await import('openai');
const { fetchAvailableModels } = await import('../src/ai/models-catalog.js');

describe('fetchAvailableModels — claude', () => {
  it('marca Sonnet como recomendado, no Opus ni Haiku (blueprint 15.1)', async () => {
    anthropicGet.mockResolvedValue({
      data: [
        { id: 'claude-opus-5', display_name: 'Claude Opus 5' },
        { id: 'claude-sonnet-5', display_name: 'Claude Sonnet 5' },
        { id: 'claude-haiku-4.5', display_name: 'Claude Haiku 4.5' },
      ],
    });

    const models = await fetchAvailableModels('claude', 'sk-ant-test');

    expect(models.find((m) => m.id === 'claude-sonnet-5')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'claude-opus-5')?.recommended).toBe(false);
    expect(models.find((m) => m.id === 'claude-haiku-4.5')?.recommended).toBe(false);
  });

  it('envuelve un fallo del proveedor como AppError EXTERNAL_SERVICE_ERROR', async () => {
    anthropicGet.mockRejectedValue(new Error('401 unauthorized'));

    await expect(fetchAvailableModels('claude', 'key-invalida')).rejects.toMatchObject({
      code: 'EXTERNAL_SERVICE_ERROR',
    });
  });
});

describe('fetchAvailableModels — gemini', () => {
  it('filtra a solo modelos gemini y recomienda flash-lite por su cuota free más alta (Fase 5)', async () => {
    async function* pager() {
      yield { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' };
      yield { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' };
      yield { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash Lite' };
      yield { name: 'models/text-embedding-004', displayName: 'Embedding' };
    }
    genaiModelsList.mockResolvedValue(pager());

    const models = await fetchAvailableModels('gemini', 'aistudio-key');

    expect(models.map((m) => m.id)).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    expect(models.find((m) => m.id === 'gemini-2.5-flash-lite')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'gemini-2.5-pro')?.recommended).toBe(false);
    expect(models.find((m) => m.id === 'gemini-2.5-flash')?.recommended).toBe(false);
  });

  it('sin variante lite en el catálogo, recomienda flash (nunca pro ni otras variantes)', async () => {
    async function* pager() {
      yield { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' };
      yield { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' };
      yield { name: 'models/gemini-2.5-flash-vision-exp', displayName: 'Gemini 2.5 Flash Vision' };
    }
    genaiModelsList.mockResolvedValue(pager());

    const models = await fetchAvailableModels('gemini', 'aistudio-key');

    expect(models.find((m) => m.id === 'gemini-2.5-flash')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'gemini-2.5-flash-vision-exp')?.recommended).toBe(false);
    expect(models.find((m) => m.id === 'gemini-2.5-pro')?.recommended).toBe(false);
  });
});

describe('fetchAvailableModels — openai', () => {
  it('filtra a chat/reasoning y excluye whisper/embeddings/dall-e', async () => {
    openaiModelsList.mockResolvedValue({
      data: [
        { id: 'gpt-4o' },
        { id: 'gpt-4o-mini' },
        { id: 'o3' },
        { id: 'whisper-1' },
        { id: 'text-embedding-3-large' },
        { id: 'dall-e-3' },
      ],
    });

    const models = await fetchAvailableModels('openai', 'sk-openai-test');

    expect(models.map((m) => m.id).sort()).toEqual(['gpt-4o', 'gpt-4o-mini', 'o3']);
    expect(models.find((m) => m.id === 'gpt-4o')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'gpt-4o-mini')?.recommended).toBe(false);
    expect(OpenAI).toHaveBeenCalledWith({ apiKey: 'sk-openai-test' });
  });
});

describe('fetchAvailableModels — deepseek (gap real: sin paquete @ai-sdk/deepseek compatible con "ai"@4, se reusa el SDK de openai apuntado a su baseURL — ver adapter.ts y models-catalog.ts)', () => {
  it('reusa el SDK de openai apuntado al baseURL de DeepSeek y recomienda flash, no la variante vision', async () => {
    openaiModelsList.mockResolvedValue({
      data: [{ id: 'deepseek-v4-flash' }, { id: 'deepseek-v4-pro' }, { id: 'deepseek-v4-flash-vision-exp' }],
    });

    const models = await fetchAvailableModels('deepseek', 'sk-deepseek-test');

    expect(models.map((m) => m.id).sort()).toEqual([
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
      'deepseek-v4-pro',
    ]);
    expect(models.find((m) => m.id === 'deepseek-v4-flash')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'deepseek-v4-pro')?.recommended).toBe(false);
    expect(models.find((m) => m.id === 'deepseek-v4-flash-vision-exp')?.recommended).toBe(false);
    expect(OpenAI).toHaveBeenCalledWith({ apiKey: 'sk-deepseek-test', baseURL: 'https://api.deepseek.com' });
  });
});

describe('fetchAvailableModels — openrouter (devuelve todos los modelos gratuitos del catálogo en vivo, sin allow-list hardcodeada)', () => {
  it('devuelve todos los :free del catálogo real y excluye los de pago', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: 'thinkingmachines/inkling:free', name: 'Inkling', context_length: 1_048_576 },
          { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra', context_length: 1_000_000 },
          { id: 'meta-llama/llama-4-maverick:free', name: 'Llama 4 Maverick', context_length: 262_144 },
          { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5', context_length: 200_000 },
          { id: 'openai/gpt-5', name: 'GPT-5', context_length: 128_000 },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.map((m) => m.id).sort()).toEqual(
      ['meta-llama/llama-4-maverick:free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'thinkingmachines/inkling:free'].sort()
    );
    expect(models.find((m) => m.id === 'nvidia/nemotron-3-ultra-550b-a55b:free')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'thinkingmachines/inkling:free')?.recommended).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/models',
      expect.objectContaining({ headers: { Authorization: 'Bearer sk-or-v1-test' } })
    );

    vi.unstubAllGlobals();
  });

  it('si no hay modelos :free devuelve un array vacío', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ data: [{ id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5' }] }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models).toEqual([]);

    vi.unstubAllGlobals();
  });

  it('marca como recomendado el de mayor puntuación (sin señales de calidad, gana el contexto)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'a/alpha:free', name: 'Alpha', context_length: 128_000 },
            { id: 'b/beta:free', name: 'Beta', context_length: 512_000 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.find((m) => m.id === 'b/beta:free')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'a/alpha:free')?.recommended).toBe(false);

    vi.unstubAllGlobals();
  });

  it('descarta los :free con contexto menor a 64K tokens (no sirven para QA de GTM)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'x/tiny:free', name: 'Tiny', context_length: 8_000 },
            { id: 'x/borderline:free', name: 'Borderline', context_length: 63_999 },
            { id: 'y/ok:free', name: 'OK', context_length: 64_000 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.map((m) => m.id)).toEqual(['y/ok:free']);

    vi.unstubAllGlobals();
  });

  it('descarta variantes de entrada y especializadas (mini/nano/xs/small/vl/sante/fin/safety/quantized)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'prov/good-big:free', name: 'Big', context_length: 512_000 },
            { id: 'prov/good-nano:free', name: 'Nano', context_length: 512_000 },
            { id: 'prov/good-mini-chat:free', name: 'Mini', context_length: 512_000 },
            { id: 'prov/laguna-xs-2.1:free', name: 'XS', context_length: 512_000 },
            { id: 'prov/inkling-small:free', name: 'Small', context_length: 512_000 },
            { id: 'prov/ling-3-flash-vl:free', name: 'VL', context_length: 512_000 },
            { id: 'prov/ling-3-flash-sante:free', name: 'Sante', context_length: 512_000 },
            { id: 'prov/ling-3-flash-fin:free', name: 'Fin', context_length: 512_000 },
            { id: 'prov/nemotron-3.5-content-safety:free', name: 'Safety', context_length: 512_000 },
            { id: 'prov/llama-q4_k_m:free', name: 'Quantized', context_length: 512_000 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.map((m) => m.id)).toEqual(['prov/good-big:free']);

    vi.unstubAllGlobals();
  });

  it('descarta modelos con parámetros explícitos menores a 10B y conserva los que no los declaran', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'liquid/lfm-2.5-2.6b:free', name: 'LFM 2.6B', context_length: 256_000 },
            { id: 'prov/old-7b:free', name: '7B', context_length: 256_000 },
            { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B', context_length: 256_000 },
            { id: 'thinkingmachines/inkling:free', name: 'Inkling', context_length: 256_000 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.map((m) => m.id).sort()).toEqual(['google/gemma-4-31b-it:free', 'thinkingmachines/inkling:free']);

    vi.unstubAllGlobals();
  });

  it('limita la lista a MAX_FREE_MODELS (10), ordenada por score de calidad', async () => {
    const freeModels = Array.from({ length: 15 }, (_, i) => ({
      id: `prov/m-${i}:free`,
      name: `Model ${i}`,
      context_length: 100_000 - i * 1_000,
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: freeModels }) })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models).toHaveLength(10);
    expect(models[0].id).toBe('prov/m-0:free');
    expect(models[0].recommended).toBe(true);
    expect(models[models.length - 1].id).toBe('prov/m-9:free');

    vi.unstubAllGlobals();
  });

  it('recomienda por calidad (parámetros + familia), no solo por contexto', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'thinkingmachines/inkling:free', name: 'Inkling', context_length: 1_000_000 },
            { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron Ultra', context_length: 262_144 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.map((m) => m.id).sort()).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'thinkingmachines/inkling:free',
    ]);
    expect(models.find((m) => m.id === 'nvidia/nemotron-3-ultra-550b-a55b:free')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'thinkingmachines/inkling:free')?.recommended).toBe(false);

    vi.unstubAllGlobals();
  });

  it('a igual contexto y parámetros, la familia conocida por tool-calling pesa más', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: [
            { id: 'prov/omega-32b:free', name: 'Omega 32B', context_length: 262_144 },
            { id: 'nvidia/nemotron-3-super-32b-a4b:free', name: 'Nemotron Super', context_length: 262_144 },
          ],
        }),
      })
    );

    const models = await fetchAvailableModels('openrouter', 'sk-or-v1-test');

    expect(models.find((m) => m.id === 'nvidia/nemotron-3-super-32b-a4b:free')?.recommended).toBe(true);
    expect(models.find((m) => m.id === 'prov/omega-32b:free')?.recommended).toBe(false);

    vi.unstubAllGlobals();
  });

  it('envuelve un fallo del proveedor (key inválida) como AppError EXTERNAL_SERVICE_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));

    await expect(fetchAvailableModels('openrouter', 'key-invalida')).rejects.toMatchObject({
      code: 'EXTERNAL_SERVICE_ERROR',
    });

    vi.unstubAllGlobals();
  });
});
