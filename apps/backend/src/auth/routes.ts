/**
 * Monta el handler de Better Auth (`/api/auth/*`) sobre Fastify.
 *
 * Fastify parsea el body de `application/json` por default y drena el
 * stream de `request.raw` antes de que el handler corra — para cuando
 * `toNodeHandler` intenta leer el body desde `request.raw`, ya no queda
 * nada que leer. La solución (patrón documentado de Better Auth para
 * frameworks que no son Node "puro", ver plan M1) es registrar estas rutas
 * en un plugin propio (encapsulado — los content type parsers de Fastify
 * no se filtran fuera de su scope) y ahí reemplazar el parser por uno que
 * no consuma el stream, dejándoselo entero a `toNodeHandler`.
 */
import type { FastifyInstance } from 'fastify';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth.js';

export function registerBetterAuthRoutes(app: FastifyInstance): void {
  void app.register(async (scoped) => {
    const passThrough = (_request: unknown, payload: unknown, done: (err: Error | null, body?: unknown) => void) => {
      done(null, payload);
    };
    scoped.addContentTypeParser('application/json', passThrough);
    scoped.addContentTypeParser('*', passThrough);

    scoped.all('/api/auth/*', async (request, reply) => {
      reply.hijack();
      await toNodeHandler(auth)(request.raw, reply.raw);
    });
  });
}
