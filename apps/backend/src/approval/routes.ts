/**
 * Endpoints del panel de aprobación.
 * CRÍTICO (ver SECURITY.md, principio de diseño): el approvalRecordId
 * que gtm_publish_version verifica se crea EN ESTE MISMO REQUEST HTTP,
 * disparado por un clic humano autenticado — nunca lo genera ni lo recibe
 * el servidor MCP, y el modelo de IA nunca llama a esta ruta.
 *
 * `approvedBy`/`rejectedBy` salen de la sesión real (M1/M3), no del body —
 * un usuario con rol approver+ no puede firmar la aprobación con el email
 * de otra persona con solo cambiar el body del request.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, eq, inArray } from 'drizzle-orm';
import { createApprovalRecord } from './store.js';
import { AppError } from '../lib/errors.js';
import { isApprovedForPublish, syncPauseState } from './publish-split.js';
import { computeWorkspaceDiff, withoutTrackingSdkInstall } from './diff.js';
import { listRejections, markPendingItemsRejected, recordRejection } from './rejections.js';
import { gtm_create_version, gtm_publish_version } from '../mcp/tools/gtm.tools.js';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import { listMostRecentPendingItemsForEntities } from '../gtm/pending-items.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { authorize } from '../lib/authorize.js';
import { db } from '../db/client.js';
import { pendingItems } from '../db/schema.js';

const publishBodySchema = z.object({
      // `.trim().min(1)`: un id vacío creaba el `approval_record` y lo consumía
      // antes de que GTM rechazara, dejando registros huérfanos (auditoría 2026-09-19).
      containerVersionId: z.string().trim().min(1),
});

const workspaceOverrideBodySchema = z.object({
  workspaceId: z.string().optional(),
  // Selección por checkbox del Panel de aprobación (penditems de este
  // workspace): sin itemIds publica/pertenece todo (comportamiento de
  // siempre); con itemIds, solo esos quedan activos en la versión.
  itemIds: z.array(z.string()).optional(),
});

const rejectBodySchema = z.object({
  workspaceId: z.string(),
  // Acota el rechazo a los items seleccionados; sin itemIds se rechaza el
  // workspace completo (comportamiento de siempre).
  itemIds: z.array(z.string()).optional(),
  note: z.string().optional(),
});

/**
 * La pantalla y el contador del menú piden lo mismo a la vez: comparten la
 * comparación en curso. No se guarda nada después de que termina.
 */
const diffsInFlight = new Map<string, ReturnType<typeof computeWorkspaceDiff>>();

function sharedDiff(propertyAlias: string, workspaceId: string): ReturnType<typeof computeWorkspaceDiff> {
  const key = JSON.stringify([propertyAlias, workspaceId]);
  let diff = diffsInFlight.get(key);
  if (!diff) {
    diff = computeWorkspaceDiff(propertyAlias, workspaceId, { reuse: true }).finally(() => diffsInFlight.delete(key));
    diffsInFlight.set(key, diff);
  }
  return diff;
}

export function registerApprovalRoutes(app: FastifyInstance): void {
  /**
   * "Diff de lo que va a publicarse" (REQUIREMENTS.md "④") — compara un
   * workspace (el activo de la propiedad, o el que se pida por
   * `?workspaceId=` para revisar un workspace aislado) contra la última
   * versión publicada.
   */
  app.get<{ Params: { propertyAlias: string }; Querystring: { workspaceId?: string } }>(
    '/api/properties/:propertyAlias/diff',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const workspaceId = await resolveWorkspaceId(propertyAlias, request.query.workspaceId);
      // `withoutTrackingSdkInstall`: el tag del SDK de tracking nunca se muestra
      // en el Panel de aprobación (decisión protegida del producto).
      return withoutTrackingSdkInstall(await sharedDiff(propertyAlias, workspaceId));
    }
  );

  /**
   * Crea la versión que se va a aprobar/publicar — `POST /publish` exige un
   * `containerVersionId` ya existente, y no había ninguna ruta HTTP para
   * generar uno fuera del flujo de QA (`src/qa/routes.ts` lo hace como
   * efecto secundario de `run-qa`). Envuelve `gtm_create_version` igual que
   * esa ruta, para que el Panel de aprobación pueda pedir uno justo antes de
   * aprobar, sobre lo que esté en el workspace en ese momento (activo, o el
   * elegido explícitamente si es uno aislado).
   *
   * Regla de producto "solo pasan los aprobados":
   * ANTES de versionar se sincroniza el estado de pausa con el QA — los tags
   * no aprobados quedan pausados (inertes) en la versión que se aprueba y el
   * catálogo los omite al reconciliar. Nunca se bloquea la publicación.
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/versions',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'approver');
      const { workspaceId: override, itemIds } = workspaceOverrideBodySchema.parse(request.body ?? {});
      const workspaceId = await resolveWorkspaceId(propertyAlias, override);

      // Selección por checkbox → ids de GTM de los items marcados (el checkbox
      // de la tabla corresponde al pending item de SU propiedad/workspace;
      // los ids que no sean de este workspace se ignoran, nunca se asume).
      let selectedTagIds: ReadonlySet<string> | undefined;
      if (itemIds && itemIds.length > 0) {
        const rows = await db
          .select()
          .from(pendingItems)
          .where(
            and(
              eq(pendingItems.propertyAlias, propertyAlias),
              eq(pendingItems.workspaceId, workspaceId),
              inArray(pendingItems.id, itemIds)
            )
          );
        // Fail-closed: una selección que no corresponde a ningún item de ESTE
        // workspace (ids viejos, de otra propiedad, workspace rotado) no puede
        // degradar a "publicar todo" — antes `selectedTagIds` quedaba vacío y el
        // split lo interpretaba como "sin selección" (auditoría 2026-09-19).
        if (rows.length === 0) {
          throw new AppError(
            'VALIDATION_ERROR',
            'La selección no coincide con los cambios pendientes de esta propiedad, así que no se creó ninguna versión. Vuelve a elegir los tags que quieres publicar.'
          );
        }
        selectedTagIds = new Set(rows.map((row) => row.entityId));
      }

      await syncPauseState(propertyAlias, workspaceId, selectedTagIds ? { selectedTagIds } : undefined);
      return gtm_create_version(propertyAlias, workspaceId, `aprobación-${Date.now()}`);
    }
  );

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/publish',
    async (request, reply) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'approver');
      const body = publishBodySchema.parse(request.body);

      // Solo se publica una versión que pasó por el panel (el gate de "solo pasan
      // los aprobados" corre en POST /versions, no acá): una versión creada por el
      // QA (`agent-qa-*`) tiene TODOS los tags activos y saltearía el pausado de
      // los no aprobados (auditoría 2026-09-19). Se valida contra GTM que exista,
      // sea de ESTA propiedad y no venga del ciclo de QA.
      const property = await getProperty(propertyAlias);
      // Solo "no existe" cuenta como ausente: un fallo de GTM se muestra tal cual.
      const version = await getGtmClient()
        .getVersion(property, body.containerVersionId)
        .catch((error: unknown) => {
          if (error instanceof AppError && error.code === 'GTM_NOT_FOUND') return null;
          throw error;
        });
      if (!version) {
        throw new AppError(
          'VALIDATION_ERROR',
          `La versión ${body.containerVersionId} no existe en el contenedor de "${propertyAlias}".`
        );
      }
      if (String(version.name ?? '').startsWith('agent-qa-')) {
        throw new AppError(
          'VALIDATION_ERROR',
          'Esa versión la creó el QA y tiene activos todos los tags, incluso los que no pasaron la validación. Publica la versión que se generó en Aprobación.'
        );
      }

      // Rechazo y publicación pueden llegar en requests distintos. El
      // rechazo no debe quedar reducido a una marca visual en Pendientes:
      // revalidamos el estado más reciente de cada tag activo de la versión
      // justo antes de crear el approval record. Si alguien rechazó uno entre
      // POST /versions y este POST /publish, no se publica silenciosamente.
      const activeVersionTagIds = (version.tag ?? [])
        .filter((tag) => tag.paused !== true && tag.tagId)
        .map((tag) => String(tag.tagId));
      const latestPendingByEntity = await listMostRecentPendingItemsForEntities(propertyAlias, activeVersionTagIds);
      const rejectedActiveTags = activeVersionTagIds.filter(
        (tagId) => latestPendingByEntity.get(tagId)?.rejectedAt !== null && latestPendingByEntity.get(tagId) !== undefined
      );
      if (rejectedActiveTags.length > 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          'La versión contiene tags rechazados desde que se creó. Vuelve a revisar el workspace y genera una nueva versión antes de publicar.'
        );
      }
      // Misma regla que `syncPauseState`, comprobada otra vez sobre la versión real
      // (falla cerrado): un tag activo con validación pendiente no puede publicarse,
      // venga la versión de donde venga. Los tags sin pending item no necesitan QA.
      const unvalidatedActiveTags = activeVersionTagIds.filter((tagId) => {
        const item = latestPendingByEntity.get(tagId);
        return item !== undefined && !isApprovedForPublish(item);
      });
      if (unvalidatedActiveTags.length > 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          'La versión tiene tags activos que aún no pasan la validación. Genera una nueva versión desde Aprobación para que queden en pausa antes de publicar.'
        );
      }

      const approval = await createApprovalRecord({
        propertyAlias,
        action: 'publish',
        containerVersionId: body.containerVersionId,
        approvedBy: session.email,
      });

      const result = await gtm_publish_version(propertyAlias, body.containerVersionId, approval.id);
      reply.status(200).send(result);
    }
  );

  /**
   * "Rechazar/pedir ajustes" (REQUIREMENTS.md "④") — a propósito NO toca
   * `approval_records` ni llama a ninguna tool de GTM: el workspace
   * acumulado sigue exactamente como está, esto solo deja constancia de
   * que alguien lo revisó y pidió cambios (ver src/approval/rejections.ts).
   *
   * Además de la bitácora por-workspace, les marca los pending items del
   * workspace como rechazados (`pending_items.rejected_at/note`): el
   * Detalle de Validación muestra "Rechazado" para esos items hasta que
   * run-qa los vuelva a encolar (src/qa/routes.ts).
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/reject',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'approver');
      const body = rejectBodySchema.parse(request.body);
      // `body.workspaceId` viene del cliente: pasa por `resolveWorkspaceId`,
      // que verifica contra GTM que el workspace pertenezca a ESTA propiedad
      // (sin eso, un approver de A podía rechazar los pendientes de B).
      const workspaceId = await resolveWorkspaceId(propertyAlias, body.workspaceId);
      await markPendingItemsRejected({ propertyAlias, workspaceId, itemIds: body.itemIds, note: body.note });
      const rejection = await recordRejection({
        propertyAlias,
        workspaceId,
        rejectedBy: session.email,
        note: body.note,
      });
      return rejection;
    }
  );

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/rejections', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return listRejections(propertyAlias);
  });
}
