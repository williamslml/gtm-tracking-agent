import type { AiProvider, ApiKeyProvider } from './types';

export const PROVIDER_LABEL: Record<AiProvider, string> = {
  claude: 'Claude (Anthropic)',
  gemini: 'Gemini (Google)',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  chatgpt: 'ChatGPT (tu suscripción)',
};

export const PROVIDERS: ApiKeyProvider[] = ['claude', 'gemini', 'openai', 'deepseek', 'openrouter'];

export const PROVIDER_KEY_PLACEHOLDER: Record<ApiKeyProvider, string> = {
  claude: 'sk-ant-…',
  gemini: 'AIza…',
  openai: 'sk-…',
  deepseek: 'sk-…',
  openrouter: 'sk-or-v1-…',
};

/** Página oficial de cada proveedor para generar una API key nueva — enlazada desde el formulario de conexión (Ajustes → Modelo de IA) para que el usuario no tenga que buscarla por su cuenta. */
export const PROVIDER_KEY_URL: Record<ApiKeyProvider, string> = {
  claude: 'https://platform.claude.com/settings/keys',
  gemini: 'https://aistudio.google.com/apikey',
  openai: 'https://platform.openai.com/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  openrouter: 'https://openrouter.ai/keys',
};
