/**
 * Completar perfil tras el primer login por Google (ver
 * apps/frontend/app/complete-profile) — quien entra por Google todavía no
 * tiene ninguna contraseña de la app. `auth.api.setPassword` es el endpoint
 * real de better-auth para esto, pero está marcado `serverOnly`: no queda
 * expuesto en `/api/auth/*` (src/auth/routes.ts reenvía tal cual al router
 * HTTP de better-auth, que nunca registra los endpoints server-only) — hace
 * falta esta ruta chica que lo invoque desde el servidor, mismo patrón que
 * `requireSession` (src/lib/session-auth.ts).
 */
import type { FastifyInstance } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import { auth } from './auth.js';
import { AppError } from '../lib/errors.js';

const setPasswordBodySchema = z.object({ newPassword: z.string().min(8) });

export function registerSetPasswordRoutes(app: FastifyInstance): void {
  app.post<{ Body: unknown }>('/api/auth-extra/set-password', async (request) => {
    const { newPassword } = setPasswordBodySchema.parse(request.body);
    try {
      // El gate de sesión global (src/server.ts) ya exigió una sesión válida
      // para llegar acá — auth.api.setPassword vuelve a resolverla sola a
      // partir de estos mismos headers (su propio sensitiveSessionMiddleware).
      await auth.api.setPassword({ headers: fromNodeHeaders(request.headers), body: { newPassword } });
    } catch (error) {
      throw new AppError(
        'VALIDATION_ERROR',
        error instanceof Error ? error.message : 'No se pudo guardar la contraseña.',
        {
          cause: error,
        }
      );
    }
    return { ok: true };
  });
}
