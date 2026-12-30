/** Creación y limpieza de versiones. Ninguna función de este módulo publica. */
import { protectedVersionIds } from '../../catalog/published.js';
import { pickDefaultWorkspaceId } from '../../gtm/api/workspaces.js';
import { clearActiveWorkspaceIfMatches, getGtmClient, getProperty, setActiveWorkspace } from '../../gtm/client.js';
import { reassignPendingItemsWorkspace } from '../../gtm/pending-items.js';
import { pruneQaVersions, QA_VERSION_PREFIX } from '../../gtm/versions.js';
import { AppError } from '../../lib/errors.js';
import { childLogger } from '../../lib/logger.js';
import { toConflictEntities } from './gtm-workspace-sync.tools.js';

const log = childLogger('mcp.gtm.versions');

export async function gtm_create_version(
  propertyAlias: string,
  workspaceId: string,
  name: string
): Promise<{ containerVersionId: string }> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const conflicts = toConflictEntities((await client.getWorkspaceStatus(property, workspaceId)).mergeConflict);
  if (conflicts.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `El workspace tiene ${conflicts.length} conflicto(s) sin resolver. Usa gtm_sync_workspace y gtm_resolve_conflict antes de crear una versión.`
    );
  }
  const { containerVersion, compilerError } = await client.createVersion(property, workspaceId, name);
  if (compilerError)
    throw new AppError(
      'GTM_API_ERROR',
      `GTM encontró errores al compilar la versión "${name}". Revisa los cambios con gtm_quick_preview_check.`
    );
  if (!containerVersion?.containerVersionId)
    throw new AppError('GTM_API_ERROR', `GTM no confirmó la creación de la versión "${name}".`);

  // GTM reemplaza el workspace al crear una versión: se sigue trabajando en el nuevo.
  const rotated = await client.listWorkspaces(property).then(pickDefaultWorkspaceId, () => undefined);
  if (rotated && rotated !== workspaceId) {
    await setActiveWorkspace(propertyAlias, rotated);
    const movedItems = await reassignPendingItemsWorkspace(propertyAlias, workspaceId, rotated);
    log.info({ propertyAlias, workspaceId, rotated, movedItems }, 'GTM cambió el workspace al crear la versión');
  } else if (!rotated) {
    await clearActiveWorkspaceIfMatches(propertyAlias, workspaceId);
  }
  await pruneQaVersions(propertyAlias).catch((error: unknown) => {
    log.warn({ err: error, propertyAlias }, 'no se pudieron limpiar las versiones de QA');
  });
  return { containerVersionId: containerVersion.containerVersionId };
}

export async function gtm_delete_version(propertyAlias: string, containerVersionId: string): Promise<void> {
  await gtm_cleanup_discarded_versions(propertyAlias, [containerVersionId]);
}

/** Versiones de prueba que ya se pueden borrar. No cambia nada. */
export async function gtm_list_discarded_versions(
  propertyAlias: string
): Promise<Array<{ containerVersionId: string; name: string }>> {
  const [versions, kept] = await Promise.all([
    getGtmClient().listVersions(await getProperty(propertyAlias)),
    protectedVersionIds(propertyAlias),
  ]);
  return versions
    .filter(
      (version) =>
        version.name?.startsWith(QA_VERSION_PREFIX) &&
        version.containerVersionId &&
        !kept.has(version.containerVersionId)
    )
    .map((version) => ({ containerVersionId: version.containerVersionId!, name: version.name! }));
}

export async function gtm_cleanup_discarded_versions(propertyAlias: string, versionIds: string[]): Promise<void> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const kept = await protectedVersionIds(propertyAlias);
  const blocked = versionIds.filter((id) => kept.has(id));
  if (blocked.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se borró ninguna: estas versiones están publicadas, lo estuvieron o están listas para publicar: ${blocked.join(', ')}.`
    );
  }
  const isTest = new Set(
    (await client.listVersions(property))
      .filter((version) => version.name?.startsWith(QA_VERSION_PREFIX))
      .map((version) => version.containerVersionId)
  );
  const foreign = versionIds.filter((id) => !isTest.has(id));
  if (foreign.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se borró ninguna: estas versiones no son de prueba del plugin: ${foreign.join(', ')}. Si ya no sirven, bórralas en GTM.`
    );
  }
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const id of versionIds) {
    await client.deleteVersion(property, id).then(
      () => deleted.push(id),
      () => failed.push(id)
    );
  }
  if (failed.length > 0) {
    throw new AppError(
      'GTM_API_ERROR',
      `Se borraron: ${deleted.join(', ') || 'ninguna'}. No se pudieron borrar: ${failed.join(', ')}. GTM no deja borrar la versión más reciente de un contenedor: se podrá cuando exista otra.`
    );
  }
}
