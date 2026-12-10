/**
 * Gate de autenticación de las rutas HTTP del backend (src/server.ts) —
 * reemplaza el token compartido interino (antes src/lib/api-auth.ts) ahora
 * que hay identidad real (Better Auth, src/auth/auth.ts). No se apila sobre
 * el gate anterior, lo reemplaza (ver CLAUDE.md/CONVENTIONS.md sobre no
 * acumular capas de auth a medias).
 *
 * Verifica una sesión real de Better Auth a partir de la cookie que manda
 * el request — nunca confía en un userId/organizationId que venga como
 * parámetro del cliente (capa 1 de la defensa en profundidad del plan de
 * multitenancy: la sesión es la única fuente de verdad de quién eres).
 */
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyRequest } from 'fastify';
import { auth } from '../auth/auth.js';
import { AppError } from './errors.js';
import { isDesktopAuthEnabled, requireDesktopSession } from './desktop-auth.js';

export interface AuthenticatedSession {
  userId: string;
  email: string;
  /** Organización activa en la sesión (authClient.organization.setActive()) — null si el usuario todavía no eligió ninguna. */
  activeOrganizationId: string | null;
}

/**
 * Lanza AppError('UNAUTHORIZED', ...) si no hay una sesión válida: de Better
 * Auth, o en la app de escritorio el token local firmado por Electron (lib/desktop-auth.ts).
 */
export async function requireSession(request: FastifyRequest): Promise<AuthenticatedSession> {
  if (isDesktopAuthEnabled()) return requireDesktopSession(request);
  const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
  if (!session) {
    throw new AppError('UNAUTHORIZED', 'Tu sesión terminó. Inicia sesión para continuar.');
  }
  return {
    userId: session.user.id,
    email: session.user.email,
    activeOrganizationId: session.session.activeOrganizationId ?? null,
  };
}
