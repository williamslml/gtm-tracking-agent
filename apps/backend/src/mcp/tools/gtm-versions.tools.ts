/**
 * Herramientas gtm_* de versionado, publicación y rollback (Fase 5). La publicación y el rollback exigen un approvalRecordId verificado server-side.
 */
import { getGtmClientForCredential, getPublishGtmClientForCredential, getProperty, setActiveWorkspace, clearActiveWorkspaceIfMatches, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { pruneJunkVersions } from '../../gtm/versions.js';
import { pickDefaultWorkspaceId } from '../../gtm/api/workspaces.js';
import { resolvePublishCredential, type ResolvedGtmCredential } from '../../gtm/credentials.js';
import { reassignPendingItemsWorkspace } from '../../gtm/pending-items.js';
import { assertRollbackTargetInHistory, listPublishedVersionIds, recordPublishHistory } from '../../gtm/publish-history.js';
import { isClearlyNotPublished } from '../../approval/publish-outcome.js';
import { releaseApprovalRecord, verifyAndConsumeApprovalRecord } from '../../approval/store.js';
import { reconcileAfterPublish, reconcileAfterRollback } from '../../catalog/reconcile.js';
import { sendPublishedEmail, sendRollbackEmail } from '../../notifications/service.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';
import type { tagmanager_v2 } from 'googleapis';
import { toConflictEntities } from './gtm-workspace-sync.tools.js';

const log = childLogger('mcp.gtm.tools');

// --- Versionado (Fase 5, ver ARCHITECTURE.md secciones 8.4 y 17) ---
// Usan el cliente del agente normal (scope edit.containerversions, SIN
// publish) — crear/borrar versiones no publica nada.

/**
 * Gap real (auditoría del sweep): ARCHITECTURE.md 9.2 documenta el "flujo
 * obligatorio antes de cualquier gtm_create_version" (chequear estado →
 * sincronizar → resolver conflictos), pero hasta este fix era solo un
 * comentario — nada impedía crear una versión con conflictos de merge sin
 * resolver. Ahora se chequea acá mismo, con el mismo método que ya usa
 * gtm_get_workspace_status (toConflictEntities, definida más abajo).
 */
export async function gtm_create_version(
  propertyAlias: string,
  workspaceId: string,
  name: string,
  credential?: ResolvedGtmCredential
): Promise<{ containerVersionId: string }> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  const status = await client.getWorkspaceStatus(property, workspaceId);
  const conflicts = toConflictEntities(status.mergeConflict);
  if (conflicts.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El workspace tiene ${conflicts.length} conflicto(s) de merge sin resolver. Usa gtm_sync_workspace y gtm_resolve_conflict antes de crear una versión.`
    );
  }
  const { containerVersion } = await client.createVersion(property, workspaceId, name);
  if (!containerVersion?.containerVersionId) {
    throw new AppError('GTM_API_ERROR', `GTM no devolvió containerVersionId al crear la versión "${name}"`);
  }
  // Bug real corregido (2026-09-14): la API de GTM borra `workspaceId` como
  // efecto colateral de crear la versión (ver comentario de
  // `clearActiveWorkspaceIfMatches` en gtm/client.ts) — si era el workspace
  // activo de la propiedad, la referencia en la base queda apuntando a algo
  // que ya no existe.
  //
  // Verificado contra GTM el 2026-09-18: el contenedor queda con una default
  // NUEVA en cada `create_version` (48 → 49 → …). Así que no alcanza con
  // limpiar: se re-resuelve la default vigente y se reapuntan la propiedad y los
  // pending items (si no, el Panel de Pendientes de esa propiedad queda vacío
  // porque los items filtran por un workspace inexistente).
  // getOrCreateDefaultWorkspace puede no existir en un cliente falso (tests) o
  // fallar por red: en ese caso se cae al comportamiento anterior (limpiar la
  // referencia), nunca romper el versionado por esto. Se usa el listado (no el
  // "getOrCreate") a propósito: después de `create_version` GTM SIEMPRE deja una
  // default, así que acá no corresponde crear workspaces.
  const rotatedWorkspaceId = await (async () => {
    try {
      const workspaces = await client.listWorkspaces(property);
      return pickDefaultWorkspaceId(workspaces) ?? null;
    } catch {
      return null;
    }
  })();
  if (rotatedWorkspaceId && rotatedWorkspaceId !== workspaceId) {
    await setActiveWorkspace(propertyAlias, rotatedWorkspaceId);
    const movedItems = await reassignPendingItemsWorkspace(propertyAlias, workspaceId, rotatedWorkspaceId);
    log.info(
      { propertyAlias, previousWorkspaceId: workspaceId, workspaceId: rotatedWorkspaceId, movedItems },
      'workspace rotada por create_version: propiedad e items reapuntados'
    );
  } else {
    await clearActiveWorkspaceIfMatches(propertyAlias, workspaceId);
  }

  // Limpieza de versiones basura: el QA crea una versión por corrida y el
  // contenedor se llena de versiones que nadie publica (pedido explícito del
  // usuario, 2026-09-19). Se conserva la publicada y las más nuevas. Nunca rompe
  // el versionado: si falla, se loguea y se sigue.
  try {
    await pruneJunkVersions(propertyAlias);
  } catch (error) {
    log.warn({ err: error, propertyAlias }, 'no se pudieron limpiar las versiones basura');
  }

  return { containerVersionId: containerVersion.containerVersionId };
}

export async function gtm_delete_version(
  propertyAlias: string,
  containerVersionId: string,
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  await assertNotInPublishHistory(propertyAlias, [containerVersionId]);
  await client.deleteVersion(property, containerVersionId);
}

/** Las versiones publicadas son destinos de rollback: nunca se borran. */
async function assertNotInPublishHistory(propertyAlias: string, versionIds: string[]): Promise<void> {
  const published = await listPublishedVersionIds(propertyAlias);
  const protectedIds = versionIds.filter((id) => published.has(id));
  if (protectedIds.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se puede borrar: la(s) versión(es) ${protectedIds.join(', ')} está(n) en el historial de publicaciones de "${propertyAlias}".`
    );
  }
}

/**
 * Borra varias versiones de intento en paralelo (ej. versiones "qa-attempt-N"
 * descartadas) — no hay orden de dependencia entre ellas, a diferencia del
 * ciclo bind→publish→delete descripto en ARCHITECTURE.md 8.4.
 */
export async function gtm_cleanup_discarded_versions(
  propertyAlias: string,
  versionIds: string[],
  credential?: ResolvedGtmCredential
): Promise<void> {
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);
  await assertNotInPublishHistory(propertyAlias, versionIds);
  await Promise.all(versionIds.map((id) => client.deleteVersion(property, id)));
}

// --- Publicación y rollback (Fase 5, scope tagmanager.publish) ---
//
// CRÍTICO (ver CLAUDE.md, regla no negociable, y SECURITY.md): ambas
// funciones verifican approvalRecordId server-side ANTES de tocar GTM, y
// resuelven la credencial de publicación vía resolvePublishCredential()
// (siempre la Service Account de publicación, `{ source: 'service_account' }`
// — el viejo modelo de credencial OAuth self-service por-propiedad,
// `kind='publish'`, se sacó del todo, ver src/gtm/credentials.ts)
// — nunca getGtmClient()/resolveAgentCredential() del flujo automático. Si la
// verificación falla, se lanza AppError y no se ejecuta ninguna llamada de
// publicación real.

/**
 * La llamada real de publicación, común a publicar y revertir. Solo se llama
 * con el approvalRecordId ya verificado y consumido. Si GTM claramente no
 * publicó (rechazo antes o durante la llamada, o error de compilación), la
 * aprobación se libera; si no se sabe qué pasó, queda consumida.
 */
async function publishWithApproval(input: {
  property: GtmPropertyRecord;
  propertyAlias: string;
  containerVersionId: string;
  approvalRecordId: string;
  operation: 'la publicación' | 'el rollback';
  compileErrorMessage: string;
  beforePublish?: (client: GtmClient) => Promise<void>;
}): Promise<GtmClient> {
  let publishRequested = false;
  let compileFailed = false;
  try {
    const publishClient = getPublishGtmClientForCredential(await resolvePublishCredential(input.propertyAlias));
    await input.beforePublish?.(publishClient);
    publishRequested = true;
    const { compilerError } = await publishClient.publishVersion(input.property, input.containerVersionId);
    if (compilerError) {
      compileFailed = true;
      throw new AppError('GTM_API_ERROR', input.compileErrorMessage);
    }
    return publishClient;
  } catch (error) {
    const notPublished = !publishRequested || compileFailed || isClearlyNotPublished(error);
    log.warn(
      {
        propertyAlias: input.propertyAlias,
        containerVersionId: input.containerVersionId,
        approvalRecordId: input.approvalRecordId,
        notPublished,
      },
      notPublished
        ? `${input.operation} falló sin cambios en GTM: se libera la aprobación`
        : `${input.operation} falló sin saber si GTM aplicó el cambio: la aprobación queda consumida`
    );
    if (notPublished) {
      await releaseApprovalRecord(input.approvalRecordId);
      if (error instanceof AppError) throw error;
      throw new AppError('GTM_API_ERROR', `Falló ${input.operation} y GTM no publicó nada. Puedes reintentar.`, {
        cause: error,
      });
    }
    throw new AppError(
      error instanceof AppError ? error.code : 'GTM_API_ERROR',
      `Falló ${input.operation} de la versión "${input.containerVersionId}" y no se sabe si GTM la aplicó. ` +
        'Revisa la versión publicada en GTM; si no cambió, un approver apruebe de nuevo para reintentar.',
      { cause: error }
    );
  }
}

/**
 * La versión ya está publicada: un fallo al registrarla o avisar no puede
 * mostrarse como una publicación fallida, porque llevaría a publicar otra vez.
 */
async function afterPublish(step: string, containerVersionId: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    log.error({ err: error, step, containerVersionId }, 'la versión se publicó pero falló un paso posterior');
  }
}

export async function gtm_publish_version(
  propertyAlias: string,
  containerVersionId: string,
  approvalRecordId: string
): Promise<{ published: boolean }> {
  const property = await getProperty(propertyAlias);
  const approval = await verifyAndConsumeApprovalRecord({
    id: approvalRecordId,
    propertyAlias,
    action: 'publish',
    containerVersionId,
  });

  const publishClient = await publishWithApproval({
    property,
    propertyAlias,
    containerVersionId,
    approvalRecordId,
    operation: 'la publicación',
    compileErrorMessage: `GTM reportó errores de compilación al publicar la versión "${containerVersionId}"`,
  });

  await afterPublish('historial', containerVersionId, () =>
    recordPublishHistory({ propertyAlias, containerVersionId, approvedBy: approval.approvedBy, isRollback: false })
  );
  await afterPublish('catálogo', containerVersionId, () =>
    reconcileAfterPublish(publishClient, property, containerVersionId, approval.approvedBy)
  );
  // approval.approvedBy es el EMAIL de quien aprobó (session.email, ver
  // src/approval/routes.ts) — sendPublishedEmail lo resuelve a un userId
  // real de Better Auth internamente (ver src/notifications/service.ts).
  await afterPublish('correo', containerVersionId, () => sendPublishedEmail(approval.approvedBy, containerVersionId));

  return { published: true };
}

/**
 * No repite el ciclo de QA — una versión ya publicada anteriormente ya pasó
 * por QA y aprobación en su momento (ver ARCHITECTURE.md 17.1). Internamente
 * es la misma llamada de publicación (`versions.publish`), apuntando a una
 * versión ya existente.
 */
export async function gtm_rollback_to_version(
  propertyAlias: string,
  targetVersionId: string,
  approvalRecordId: string
): Promise<{ published: boolean }> {
  const property = await getProperty(propertyAlias);
  await assertRollbackTargetInHistory(propertyAlias, targetVersionId);
  const approval = await verifyAndConsumeApprovalRecord({
    id: approvalRecordId,
    propertyAlias,
    action: 'rollback',
    containerVersionId: targetVersionId,
  });

  let previouslyLive: tagmanager_v2.Schema$ContainerVersion | null = null;
  const publishClient = await publishWithApproval({
    property,
    propertyAlias,
    containerVersionId: targetVersionId,
    approvalRecordId,
    operation: 'el rollback',
    compileErrorMessage: `GTM reportó errores de compilación al revertir a la versión "${targetVersionId}"`,
    beforePublish: async (client) => {
      previouslyLive = await client.getLiveVersion(property).catch(() => null);
    },
  });
  const previousVersionId = (previouslyLive as tagmanager_v2.Schema$ContainerVersion | null)?.containerVersionId;

  await afterPublish('historial', targetVersionId, () =>
    recordPublishHistory({
      propertyAlias,
      containerVersionId: targetVersionId,
      approvedBy: approval.approvedBy,
      isRollback: true,
      rolledBackFromVersionId: previousVersionId ?? null,
    })
  );
  await afterPublish('catálogo', targetVersionId, () =>
    reconcileAfterRollback(publishClient, property, targetVersionId, approval.approvedBy)
  );
  // Nunca opcional (ver ARCHITECTURE.md 17.4) — sendRollbackEmail no
  // consulta notification_preferences, se envía siempre.
  await afterPublish('correo', targetVersionId, () =>
    sendRollbackEmail(propertyAlias, {
      fromVersionId: previousVersionId ?? 'desconocida',
      toVersionId: targetVersionId,
      rolledBackBy: approval.approvedBy,
      rolledBackAt: new Date(),
    })
  );

  return { published: true };
}
