/**
 * Endpoints del Panel de conexión — ver REQUIREMENTS.md sección 1.5, "①".
 * Guarda el modelo elegido (proveedor + modelo + API key, cifrada en
 * reposo) y expone la lista de modelos disponibles consultada en vivo con
 * la propia API key del usuario — nunca se
 * persiste esa consulta, es de paso.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getUserModelConfigView, saveUserModelConfig } from './adapter.js';
import { fetchAvailableModels } from './models-catalog.js';
import { requireSelf } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { checkRateLimit } from '../lib/rate-limit.js';

const providerSchema = z.enum(['claude', 'gemini', 'openai', 'deepseek', 'openrouter']);

const saveModelConfigBodySchema = z.object({
  provider: providerSchema,
  selectedModel: z.string(),
  apiKey: z.string(),
});

const availableModelsBodySchema = z.object({
  apiKey: z.string(),
});

export function registerModelConfigRoutes(app: FastifyInstance): void {
  app.get<{ Params: { userId: string } }>('/api/users/:userId/model-config', async (request) => {
    await requireSelf(request, request.params.userId);
    const view = await getUserModelConfigView(request.params.userId);
    return view ? { connected: true, ...view } : { connected: false };
  });

  app.post<{ Params: { userId: string }; Body: unknown }>('/api/users/:userId/model-config', async (request, reply) => {
    await requireSelf(request, request.params.userId);
    const body = saveModelConfigBodySchema.parse(request.body);
    await saveUserModelConfig({ userId: request.params.userId, ...body });
    const view = await getUserModelConfigView(request.params.userId);
    reply.status(200).send({ connected: true, ...view });
  });

  // No persiste nada — solo reenvía la consulta en vivo al proveedor con la
  // API key que el usuario está por guardar (o ya guardó). Gap real de
  // auditoría de seguridad: sin límite, cualquier sesión autenticada podía
  // usar esto como oráculo para probar en bulk API keys robadas contra 5
  // proveedores de IA — rate limit por usuario (no por IP, ver rate-limit.ts).
  app.post<{ Params: { provider: string }; Body: unknown }>(
    '/api/model-providers/:provider/available-models',
    async (request) => {
      const session = await requireSession(request);
      checkRateLimit(`available-models:${session.userId}`, { max: 10, windowMs: 60_000 });
      const provider = providerSchema.parse(request.params.provider);
      const { apiKey } = availableModelsBodySchema.parse(request.body);
      return fetchAvailableModels(provider, apiKey);
    }
  );
}
