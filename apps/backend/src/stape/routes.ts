/** Conexión con Google de la persona autenticada y botón «Sincronizar». */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APP_NAME } from '../config/app.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { requireSession } from '../lib/session-auth.js';
import { anyGoogleAccountAllowed } from './account.js';
import { connections } from './connection.js';
import { STAPE_CALLBACK_PATH } from './redirect.js';
import { googleSync } from './sync.js';

const log = childLogger('stape');
const serverSchema = z.object({ server: z.enum(['gtm', 'ga4']) });
const callbackSchema = z.object({ state: z.string().min(1).max(128), code: z.string().min(1).max(4096).optional(), error: z.string().max(256).optional() });

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (message: string) =>
  `<!doctype html><html lang="es"><meta charset="utf-8"><title>${escapeHtml(APP_NAME)}</title><p>${escapeHtml(message)}</p></html>`;

export function registerGoogleRoutes(app: FastifyInstance): void {
  app.get('/api/google/status', async (request) => {
    const session = await requireSession(request);
    const [state, accounts, errors, snapshot] = await Promise.all([
      connections.status(session.userId),
      connections.accounts(session.userId),
      connections.errors(session.userId),
      googleSync.snapshot(session.userId),
    ]);
    return { email: session.email, anyAccount: anyGoogleAccountAllowed(), connections: state, accounts, errors, snapshot };
  });

  app.post('/api/google/connect', async (request) => {
    const session = await requireSession(request);
    const { server } = serverSchema.parse(request.body);
    return connections.begin(session.userId, session.email, server);
  });

  app.post('/api/google/sync', async (request) => {
    const session = await requireSession(request);
    return googleSync.sync(session.userId);
  });

  app.delete('/api/google/connection', async (request, reply) => {
    const session = await requireSession(request);
    const { server } = serverSchema.parse(request.query);
    await connections.disconnect(session.userId, server);
    reply.status(204).send();
  });

  // Sin sesión: llega el navegador del sistema. El `state` de un solo uso identifica a la persona.
  app.get(STAPE_CALLBACK_PATH, async (request, reply) => {
    reply
      .type('text/html; charset=utf-8')
      .header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', "default-src 'none'")
      .header('Referrer-Policy', 'no-referrer');
    const query = callbackSchema.safeParse(request.query);
    if (!query.success || !query.data.code) {
      return reply.status(400).send(page('No se completó la conexión. Vuelve a la aplicación e inténtalo nuevamente.'));
    }
    try {
      await connections.finish(query.data.state, query.data.code);
      return reply.send(page('La conexión quedó lista. Vuelve a la aplicación y pulsa Sincronizar.'));
    } catch (error) {
      if (!(error instanceof AppError)) log.error({ error: error instanceof Error ? error.name : 'desconocido' }, 'Fallo al autorizar');
      return reply.status(400).send(page(error instanceof AppError ? error.message : 'No se pudo completar la conexión. Inténtalo nuevamente.'));
    }
  });
}
