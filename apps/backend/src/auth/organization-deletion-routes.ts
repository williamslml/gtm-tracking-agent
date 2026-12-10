/**
 * Ciclo de vida de una organización: eliminar (con o sin plazo de gracia) y
 * cancelar una eliminación pendiente — ver src/auth/organization-deletion.ts
 * para toda la lógica. Renombrar NO tiene ninguna ruta acá:
 * `authClient.organization.update()` de Better Auth ya alcanza (owner+admin,
 * gateado del lado del servidor por el propio plugin), el frontend lo llama
 * directo.
 *
 * Todas por `:organizationId` explícito en la URL — pedido explícito: el
 * popup de detalles del selector del sidebar (`WorkspacePicker`) puede
 * abrirse para cualquier organización de la lista, no solo la activa, y
 * eliminar/cancelar tiene que funcionar igual sin activarla primero. La
 * organización nunca sale de un valor que el cliente pueda inventar sin
 * verificación: cada ruta comprueba server-side, contra `member`, que quien
 * llama de verdad pertenece a esa organización con el rol que corresponde
 * (`requireOwnerOfOrganization`/`requireMemberOfOrganization`,
 * src/lib/authorize.ts) — nunca confía en el id de la URL por sí solo.
 */
import type { FastifyInstance } from 'fastify';
import {
  cancelOrganizationDeletion,
  countActivePropertiesByOrganization,
  getOrganizationDeletionStatus,
  requestOrganizationDeletion,
} from './organization-deletion.js';
import { requireMemberOfOrganization, requireOwnerOfOrganization } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';

export function registerOrganizationDeletionRoutes(app: FastifyInstance): void {
  /**
   * Alimenta el badge de estado ("N activas"/"Inactivo") de CADA
   * organización listada en el selector del sidebar — solo lectura,
   * scopeada a las organizaciones del usuario en sesión (vía `member`), no
   * expone nada de organizaciones ajenas.
   */
  app.get('/api/organizations/active-property-counts', async (request) => {
    const session = await requireSession(request);
    const counts = await countActivePropertiesByOrganization(session.userId);
    return Object.fromEntries(counts);
  });

  app.get<{ Params: { organizationId: string } }>(
    '/api/organizations/:organizationId/deletion-status',
    async (request) => {
      await requireMemberOfOrganization(request, request.params.organizationId);
      return getOrganizationDeletionStatus(request.params.organizationId);
    }
  );

  app.post<{ Params: { organizationId: string } }>(
    '/api/organizations/:organizationId/deletion-request',
    async (request) => {
      const session = await requireOwnerOfOrganization(request, request.params.organizationId);
      return requestOrganizationDeletion(request.params.organizationId, session.userId);
    }
  );

  app.delete<{ Params: { organizationId: string } }>(
    '/api/organizations/:organizationId/deletion-request',
    async (request) => {
      await requireOwnerOfOrganization(request, request.params.organizationId);
      await cancelOrganizationDeletion(request.params.organizationId);
      return { cancelled: true };
    }
  );
}
