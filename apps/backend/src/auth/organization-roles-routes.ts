/**
 * Rol de organización del usuario en CADA una de las suyas (owner/admin/
 * member, tabla `member` de Better Auth) — un usuario puede pertenecer a
 * varias organizaciones (ver ARCHITECTURE.md 13.4), y `authClient.organization.list()`
 * devuelve las organizaciones en sí (`Organization[]`) sin el rol del
 * usuario embebido en cada una. Esta ruta chica cierra ese hueco con UNA
 * sola consulta en vez de pedirle a cada organización su lista completa de
 * miembros (N+1) solo para encontrar la fila propia — usada por
 * `apps/frontend/components/organization-switcher.tsx` y
 * `organization-guard.tsx` para mostrar el badge de rol junto a cada
 * organización.
 */
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { member } from '../db/schema.js';
import { requireSession } from '../lib/session-auth.js';

export function registerOrganizationRolesRoutes(app: FastifyInstance): void {
  app.get('/api/organizations/my-roles', async (request) => {
    const session = await requireSession(request);
    const rows = await db
      .select({ organizationId: member.organizationId, role: member.role })
      .from(member)
      .where(eq(member.userId, session.userId));
    return rows;
  });
}
