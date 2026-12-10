/**
 * Administración de accesos por propiedad (pantalla "Miembros y roles",
 * ver el plan de multitenancy M2). Invitar gente a la organización en sí ya
 * lo cubre Better Auth (`/api/auth/organization/invite-member`, ver
 * src/auth/routes.ts) — estas rutas son solo la mitad que Better Auth no
 * sabe: qué rol tiene cada quien en CADA propiedad puntual.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getProperty } from '../gtm/client.js';
import {
  getPropertyRole,
  grantPropertyAccess,
  listPropertyAccessGrants,
  revokePropertyAccess,
} from './property-access.js';
import { AppError } from '../lib/errors.js';
import { authorize } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';

const grantBodySchema = z.object({
  userId: z.string(),
  role: z.enum(['viewer', 'editor', 'approver', 'admin']),
});

export function registerPropertyAccessRoutes(app: FastifyInstance): void {
  /**
   * El rol PROPIO de quien llama, sin exigir ningún mínimo — a propósito:
   * `ui/` lo usa para decidir qué botones mostrar/ocultar (M3), y eso tiene
   * que poder responderse incluso para alguien sin ningún rol todavía
   * (para mostrarle "sin acceso" en vez de romper).
   */
  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/my-role', async (request) => {
    const session = await requireSession(request);
    const role = await getPropertyRole(request.params.propertyAlias, session.userId, session.activeOrganizationId);
    return { role };
  });

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/access', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return listPropertyAccessGrants(propertyAlias);
  });

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/access',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'admin');
      const body = grantBodySchema.parse(request.body);
      const property = await getProperty(propertyAlias);
      if (!property.organizationId) {
        throw new AppError('CONFIG_ERROR', `La propiedad "${propertyAlias}" no tiene organización asignada`);
      }
      await grantPropertyAccess(propertyAlias, property.organizationId, body.userId, body.role);
      return listPropertyAccessGrants(propertyAlias);
    }
  );

  app.delete<{ Params: { propertyAlias: string; userId: string } }>(
    '/api/properties/:propertyAlias/access/:userId',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'admin');
      await revokePropertyAccess(propertyAlias, request.params.userId);
      return listPropertyAccessGrants(propertyAlias);
    }
  );
}
