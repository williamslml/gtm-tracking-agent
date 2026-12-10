/**
 * Ciclo de vida de la conexión de Google de la organización ACTIVA — ver
 * src/gtm/organization-google-connection.ts para toda la lógica y
 * ARCHITECTURE.md 13.7 para el porqué del rediseño (independencia total
 * entre organizaciones, ya no "una sola cuenta de Google por usuario").
 *
 * Todas bajo `/active/` (mismo criterio que organization-deletion-routes.ts
 * y tag-placement-routes.ts) — la organización objetivo sale siempre de
 * `session.activeOrganizationId`, nunca de un `:organizationId` en la URL.
 * No hay forma de actuar sobre la conexión de una organización ajena por la
 * URL.
 *
 * `requireOrgAdmin` (no `requireOrgOwner`): conectar/desconectar la
 * integración de GTM es la misma clase de acción administrativa que
 * `POST /api/gtm-onboarding/setup`/`POST /api/gtm-containers`, ya gateadas
 * así — `requireOrgOwner` queda reservado a borrar la organización entera
 * (Better Auth solo le da ese permiso a owner, ver src/lib/authorize.ts).
 */
import type { FastifyInstance } from 'fastify';
import { findMostRecentGtmAdminAccount } from './credentials.js';
import { getOrganizationGoogleConnection, setOrganizationGoogleConnection } from './organization-google-connection.js';
import { disconnectOrganizationGoogleConnection } from './organization-google-connection-revoke.js';
import { gtmProperties } from '../db/schema.js';
import { db } from '../db/client.js';
import { and, eq, isNull } from 'drizzle-orm';
import { AppError } from '../lib/errors.js';
import { requireOrgAdmin } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';

export function registerOrganizationGoogleConnectionRoutes(app: FastifyInstance): void {
  app.get('/api/organizations/active/google-connection', async (request) => {
    const session = await requireSession(request);
    if (!session.activeOrganizationId) return { connected: false as const };
    const connection = await getOrganizationGoogleConnection(session.activeOrganizationId);
    if (!connection) return { connected: false as const };
    return {
      connected: true as const,
      email: connection.email,
      providerId: connection.providerId,
      isLegacyLoginAccount: connection.isLegacyLoginAccount,
      hasManageUsersScope: connection.hasManageUsersScope,
      connectedByUserId: connection.connectedByUserId,
      connectedByIsMember: connection.connectedByIsMember,
      connectedAt: connection.connectedAt,
    };
  });

  /**
   * "Reclama" para la organización activa la cuenta de Google que este admin
   * acaba de autorizar (`authClient.linkSocial`, del lado del frontend) —
   * `findMostRecentGtmAdminAccount` resuelve cuál es, mirando el Client
   * dedicado y el heredado de login. Es reconectar Y reemplazar a la vez
   * (upsert, PK = organization_id en `organization_google_connections`).
   */
  app.post('/api/organizations/active/google-connection', async (request) => {
    const session = await requireOrgAdmin(request);
    const account = await findMostRecentGtmAdminAccount(session.userId);
    if (!account) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Conecta primero una cuenta de Google (Ajustes → Integraciones) antes de asignarla a esta organización.'
      );
    }
    return setOrganizationGoogleConnection(session.activeOrganizationId!, {
      accountId: account.id,
      connectedByUserId: session.userId,
    });
  });

  app.delete('/api/organizations/active/google-connection', async (request) => {
    const session = await requireOrgAdmin(request);
    return disconnectOrganizationGoogleConnection(session.activeOrganizationId!);
  });

  /**
   * Para el modal de confirmación ANTES de reemplazar la conexión — qué
   * propiedades de la organización ACTIVA quedarían desconectadas. Devuelve
   * todas las propiedades conectadas de la organización (no filtra por
   * `granted_via_account_id`, a diferencia de la ruta vieja que reemplaza —
   * ver gtm/routes.ts — porque cualquiera de ellas depende de la conexión
   * actual de la organización, tenga o no esa columna poblada).
   */
  app.get('/api/organizations/active/google-connection/dependent-properties', async (request) => {
    const session = await requireOrgAdmin(request);
    const rows = await db
      .select({ alias: gtmProperties.alias })
      .from(gtmProperties)
      .where(
        and(eq(gtmProperties.organizationId, session.activeOrganizationId!), isNull(gtmProperties.disconnectedAt))
      );
    return rows;
  });
}
