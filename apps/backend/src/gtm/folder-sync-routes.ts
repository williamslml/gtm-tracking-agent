/**
 * "Sincronizar" en Catálogo (PLAN carpeta GTM Tracking Agent + Sincronizar) — acción que
 * dispara un humano, nunca el modelo de IA: por eso son rutas REST, sin
 * tool MCP (mismo criterio que apps/backend/src/gtm/onboarding-routes.ts).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { cleanupDeletedManagedEntities, findUnmanagedAgentEntities } from './folder-sync.js';
import { gtm_adopt_entity } from '../mcp/tools/gtm.tools.js';
import { resolveWorkspaceId } from './workspace-resolution.js';
import { authorize } from '../lib/authorize.js';

const workspaceOverrideBodySchema = z.object({ workspaceId: z.string().optional() });

const adoptBodySchema = z.object({
  workspaceId: z.string().optional(),
  entityType: z.enum(['tag', 'trigger', 'variable']),
  entityId: z.string(),
});

export function registerFolderSyncRoutes(app: FastifyInstance): void {
  /**
   * Limpia filas de `agent_managed_entities` cuya entidad ya no existe en
   * GTM (borrada a mano, automático) y devuelve lo que está en la carpeta
   * del agente sin gestionar todavía (candidatos a adoptar, uno por uno
   * desde el diálogo — nunca se adopta nada acá mismo).
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/folder-sync',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const { workspaceId: override } = workspaceOverrideBodySchema.parse(request.body ?? {});
      const workspaceId = await resolveWorkspaceId(propertyAlias, override);

      const removedCount = await cleanupDeletedManagedEntities(propertyAlias, workspaceId);
      const discovered = await findUnmanagedAgentEntities(propertyAlias, workspaceId);
      return { removedCount, discovered };
    }
  );

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/folder-sync/adopt',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const body = adoptBodySchema.parse(request.body);
      const workspaceId = await resolveWorkspaceId(propertyAlias, body.workspaceId);

      await gtm_adopt_entity(propertyAlias, workspaceId, body.entityType, body.entityId);
      return { adopted: true };
    }
  );
}
