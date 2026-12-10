/**
 * Rutas de «Continuar con ChatGPT». Solo existen en escritorio: OpenAI exige que
 * las peticiones salgan del equipo de cada persona.
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APP_NAME } from '../config/app.js';
import { db } from '../db/client.js';
import { userModelConfig } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { requireSession } from '../lib/session-auth.js';
import { saveUserModelConfig } from './adapter.js';
import { chatGpt, CHATGPT_CALLBACK_PATH } from './chatgpt.js';

const callbackSchema = z.object({
  state: z.string().min(1).max(128),
  code: z.string().min(1).max(4096).optional(),
  client_id: z.string().min(1).max(256).optional(),
  error: z.string().max(256).optional(),
});
const modelSchema = z.object({ model: z.string().min(1).max(128) });

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (message: string) =>
  `<!doctype html><html lang="es"><meta charset="utf-8"><title>${escapeHtml(APP_NAME)}</title><p>${escapeHtml(message)}</p></html>`;

export function registerChatGptRoutes(app: FastifyInstance): void {
  app.get('/api/chatgpt/status', async (request) => chatGpt.status((await requireSession(request)).userId));

  app.post('/api/chatgpt/connect', async (request) => chatGpt.begin((await requireSession(request)).userId));

  app.get('/api/chatgpt/models', async (request) => ({ models: await chatGpt.models((await requireSession(request)).userId) }));

  app.post('/api/chatgpt/model', async (request) => {
    const { userId } = await requireSession(request);
    const { model } = modelSchema.parse(request.body);
    const available = await chatGpt.models(userId);
    if (!available.some((item) => item.id === model)) throw new AppError('VALIDATION_ERROR', 'Ese modelo no está disponible en tu plan.');
    // No hay API key: el acceso vive en el almacén de la conexión.
    await saveUserModelConfig({ userId, provider: 'chatgpt', selectedModel: model, apiKey: 'plan-de-chatgpt' });
    return { selectedModel: model };
  });

  app.delete('/api/chatgpt/connection', async (request, reply) => {
    const { userId } = await requireSession(request);
    await chatGpt.disconnect(userId);
    const [config] = await db.select().from(userModelConfig).where(eq(userModelConfig.userId, userId));
    if (config?.provider === 'chatgpt') await db.delete(userModelConfig).where(eq(userModelConfig.userId, userId));
    reply.status(204).send();
  });

  // Sin sesión: llega el navegador del sistema. El `state` de un solo uso identifica la solicitud.
  app.get(CHATGPT_CALLBACK_PATH, async (request, reply) => {
    reply
      .type('text/html; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', "default-src 'none'")
      .header('Referrer-Policy', 'no-referrer');
    const query = callbackSchema.safeParse(request.query);
    if (!query.success) return reply.status(400).send(page('No se completó la conexión. Vuelve a la aplicación e inténtalo nuevamente.'));
    try {
      const { state, code, client_id: clientId, error } = query.data;
      await chatGpt.finish({ state, code, clientId, error });
      return reply.send(page('ChatGPT quedó conectado. Vuelve a la aplicación y elige un modelo.'));
    } catch (error) {
      return reply.status(400).send(page(error instanceof AppError ? error.message : 'No se pudo completar la conexión. Inténtalo nuevamente.'));
    }
  });
}
