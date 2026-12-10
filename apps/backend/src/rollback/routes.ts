/**
 * Endpoints del Historial de publicaciones y el flujo de rollback.
 * Ver ARCHITECTURE.md sección 17 para el diagrama de secuencia completo y
 * DATABASE.md para la tabla publish_history.
 * Recordatorio: el rollback NO repite el ciclo de QA completo, pero sigue
 * exigiendo confirmación humana explícita — el approvalRecordId se crea en
 * este mismo request, igual que en src/approval/routes.ts. `approvedBy`
 * sale de la sesión real (M1/M3), no del body — mismo motivo que ahí.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { publishHistory } from '../db/schema.js';
import { createApprovalRecord } from '../approval/store.js';
import { gtm_rollback_to_version } from '../mcp/tools/gtm.tools.js';
import { assertRollbackTargetInHistory } from '../gtm/publish-history.js';
import { authorize } from '../lib/authorize.js';
import {
  cancelPublishHistoryDeletion,
  daysUntilPublishHistoryDeletion,
  requestPublishHistoryDeletion,
} from './publish-history-deletion.js';

const rollbackBodySchema = z.object({
  targetVersionId: z.string().trim().min(1),
});

export function registerRollbackRoutes(app: FastifyInstance): void {
  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/publish-history', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    const rows = await db
      .select()
      .from(publishHistory)
      .where(eq(publishHistory.propertyAlias, propertyAlias))
      .orderBy(desc(publishHistory.publishedAt));
    return rows.map((row) => ({
      ...row,
      daysUntilDeletion: row.deletedAt ? daysUntilPublishHistoryDeletion(row.deletedAt) : null,
    }));
  });

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/rollback',
    async (request, reply) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'approver');
      const body = rollbackBodySchema.parse(request.body);
      // Antes de crear la aprobación, para no dejar registros huérfanos. La
      // tool lo vuelve a verificar.
      await assertRollbackTargetInHistory(propertyAlias, body.targetVersionId);

      const approval = await createApprovalRecord({
        propertyAlias,
        action: 'rollback',
        containerVersionId: body.targetVersionId,
        approvedBy: session.email,
      });

      const result = await gtm_rollback_to_version(propertyAlias, body.targetVersionId, approval.id);
      reply.status(200).send(result);
    }
  );

  app.post<{ Params: { propertyAlias: string; id: string } }>(
    '/api/properties/:propertyAlias/publish-history/:id/deletion-request',
    async (request) => {
      const { propertyAlias, id } = request.params;
      await authorize(request, propertyAlias, 'approver');
      return requestPublishHistoryDeletion(propertyAlias, id);
    }
  );

  app.delete<{ Params: { propertyAlias: string; id: string } }>(
    '/api/properties/:propertyAlias/publish-history/:id/deletion-request',
    async (request) => {
      const { propertyAlias, id } = request.params;
      await authorize(request, propertyAlias, 'approver');
      await cancelPublishHistoryDeletion(propertyAlias, id);
      return { cancelled: true };
    }
  );
}
