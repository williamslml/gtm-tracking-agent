/** Revisar cambios, preparar la versión y explicar cómo publicarla o revertirla. Aquí no se publica. */
import type { tagmanager_v2 } from 'googleapis';
import { protectedVersionIds, readLiveVersion, syncPublished } from '../catalog/published.js';
import { getPauseReasons, listAgentManagedEntities, stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../gtm/client.js';
import { listMostRecentPendingItemsForEntities } from '../gtm/pending-items.js';
import { isSdkInstallTag } from '../gtm/tagging-style.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import type { ConflictEntity } from '../gtm/types.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { withPropertyLock } from '../lib/process-lock.js';
import { gtm_create_version } from '../mcp/tools/gtm-versions.tools.js';
import { gtm_get_workspace_status, gtm_sync_workspace } from '../mcp/tools/gtm-workspace-sync.tools.js';
import { propertyState, updatePropertyState, type Publication } from '../store/state.js';
import { ALL_KINDS, isContainerPiece, listChanges, type EntityChange } from './changes.js';
import {
  applyPublishSplit,
  assertSplitIsSafe,
  computePublishSplit,
  HOLD_REASONS,
  holdReason,
  LINKER_TYPE,
  losesSequence,
  revertPauses,
  tagsTurnedOff,
  withNote,
  type PublishSplit,
} from './publish-split.js';
import { readWorkspace } from './workspace-snapshot.js';

const PREPARED_KEPT = 50;

export interface ReleaseReview {
  propertyAlias: string;
  workspaceId: string;
  live: { containerVersionId: string; name: string | null } | null;
  conflicts: ConflictEntity[];
  changes: EntityChange[];
  readyToPublish: Array<{ tagId: string; name: string; evidence: string | null }>;
  onHold: Array<{ tagId: string; name: string; reason: string; isLive: boolean }>;
}

export async function managedKeys(propertyAlias: string): Promise<Set<string>> {
  return new Set(
    (await listAgentManagedEntities(propertyAlias)).map((item) => `${item.entityType}:${item.gtmEntityId}`)
  );
}

async function describeSplit(
  propertyAlias: string,
  split: PublishSplit
): Promise<Pick<ReleaseReview, 'readyToPublish' | 'onHold'>> {
  const items = await listMostRecentPendingItemsForEntities(
    propertyAlias,
    split.toPublish.map((entry) => entry.tagId)
  );
  const pauseReasons = await getPauseReasons(
    propertyAlias,
    split.toPause.map((entry) => entry.tagId)
  );
  return {
    readyToPublish: split.toPublish.map(({ tagId, entityName }) => {
      const item = items.get(tagId);
      const evidence = item?.manualApprovalNote
        ? `Aprobada a mano: ${item.manualApprovalNote}`
        : item?.qaStatus === 'approved' && item.reviewedAt
          ? `Pasó el QA el ${item.reviewedAt.slice(0, 10)}`
          : null;
      return { tagId, name: entityName, evidence };
    }),
    onHold: split.toPause.map(({ tagId, entityName, reason, isLive }) => ({
      tagId,
      name: entityName,
      reason:
        reason === 'paused-by-person' && pauseReasons[tagId]
          ? `Se pausó con el plugin: actívalo si quieres incluirlo. Motivo: ${pauseReasons[tagId]}`
          : HOLD_REASONS[reason],
      isLive,
    })),
  };
}

export async function reviewRelease(propertyAlias: string, workspaceOverride?: string): Promise<ReleaseReview> {
  const property = await getProperty(propertyAlias);
  const workspaceId = await resolveWorkspaceId(propertyAlias, workspaceOverride);
  const { live } = await syncPublished(propertyAlias);
  const [{ conflicts }, workspace, split, managed] = await Promise.all([
    gtm_get_workspace_status(propertyAlias, workspaceId),
    readWorkspace(getGtmClient(), property, workspaceId),
    computePublishSplit(propertyAlias, workspaceId),
    managedKeys(propertyAlias),
  ]);
  return {
    propertyAlias,
    workspaceId,
    live: live ? { containerVersionId: live.containerVersionId!, name: live.name ?? null } : null,
    conflicts,
    changes: listChanges(
      live,
      { tag: workspace.tags, trigger: workspace.triggers, variable: workspace.variables },
      managed
    ),
    ...(await describeSplit(propertyAlias, split)),
  };
}

export const versionLink = (property: GtmPropertyRecord, versionId: string) =>
  `https://tagmanager.google.com/#/versions/accounts/${property.accountId}/containers/${property.containerId}/versions/${versionId}`;

/** Vuelve a leer la versión ya creada: lo que decide es lo que GTM guardó, no lo que se quiso guardar. */
export async function assertVersionIsPublishable(
  propertyAlias: string,
  version: tagmanager_v2.Schema$ContainerVersion
): Promise<void> {
  const live = await readLiveVersion(propertyAlias);
  const managed = await managedKeys(propertyAlias);
  const active = (version.tag ?? []).filter(
    (tag) => tag.tagId && tag.paused !== true && managed.has(`tag:${tag.tagId}`)
  );
  const items = await listMostRecentPendingItemsForEntities(
    propertyAlias,
    active.map((tag) => tag.tagId!)
  );
  const { sdkCheck } = propertyState(propertyAlias);
  const isPaused = (tag: tagmanager_v2.Schema$Tag) => tag.paused === true;
  const problems = active.flatMap((tag) => {
    const reason =
      holdReason({ tag, content: version, live, item: items.get(tag.tagId!) ?? null, sdkCheck }) ??
      (losesSequence({ tag, tags: version.tag ?? [], isPaused, live }) ? 'sequence-paused' : null);
    return reason ? [`«${stripAgentPrefix(tag.name ?? tag.tagId!)}»: ${HOLD_REASONS[reason]}`] : [];
  });
  if (problems.length > 0)
    throw new AppError('VALIDATION_ERROR', `La versión tenía tags activos sin validar. ${problems.join(' ')}`);
}

export interface PreparedRelease {
  containerPublicId: string | null;
  containerVersionId: string;
  name: string;
  link: string;
  changes: EntityChange[];
  readyToPublish: ReleaseReview['readyToPublish'];
  onHold: ReleaseReview['onHold'];
  steps: string[];
  warnings: string[];
}

export async function prepareRelease(
  propertyAlias: string,
  options: { workspaceId?: string; itemIds?: string[]; name: string; allowPausingLive?: boolean },
  operation: Operation = {}
): Promise<PreparedRelease> {
  const name = options.name.trim();
  if (!name || name.startsWith(QA_VERSION_PREFIX))
    throw new AppError('VALIDATION_ERROR', 'Escribe un nombre que ayude a reconocer la versión en GTM.');
  return withPropertyLock(
    propertyAlias,
    async () => {
      const client = getGtmClient();
      const property = await getProperty(propertyAlias);
      const workspaceId = await resolveWorkspaceId(propertyAlias, options.workspaceId);
      operation.progress?.(0, 4, 'Sincronizando el workspace');
      await syncPublished(propertyAlias);
      const { remainingConflicts } = await gtm_sync_workspace(propertyAlias, workspaceId);
      if (remainingConflicts.length > 0) {
        const names = remainingConflicts.map((item) => `«${item.entityName}»`).join(', ');
        throw new AppError(
          'GTM_CONFLICT',
          `No se creó ninguna versión: hay cambios que chocan con lo publicado en ${names}. Decide en cada uno si se queda tu cambio o lo publicado (gtm_resolve_conflict).`
        );
      }

      operation.signal?.throwIfAborted();
      operation.progress?.(1, 4, 'Revisando las pruebas');
      let selectedTagIds: Set<string> | undefined;
      if (options.itemIds) {
        const items = propertyItems(
          propertyAlias,
          options.itemIds,
          await listMostRecentPendingItemsForEntities(propertyAlias, await managedTagIds(propertyAlias))
        );
        selectedTagIds = new Set(items);
      }
      const split = await computePublishSplit(propertyAlias, workspaceId, { selectedTagIds });
      assertSplitIsSafe(split, options);
      const turnedOff = tagsTurnedOff(split).map((entry) => entry.entityName);
      const untested = split.untestedLive.map((entry) => entry.entityName);
      const paused = await applyPublishSplit(propertyAlias, workspaceId, split);

      operation.signal?.throwIfAborted();
      operation.progress?.(2, 4, 'Creando la versión');
      const { containerVersionId } = await gtm_create_version(propertyAlias, workspaceId, name).catch(
        async (error: unknown) => {
          const left = await revertPauses(propertyAlias, workspaceId, paused);
          if (error instanceof AppError && error.code === 'VALIDATION_ERROR') throw withNote(error, left);
          const reason =
            error instanceof AppError
              ? error
              : new AppError('GTM_API_ERROR', 'GTM no terminó de crear la versión.', { cause: error });
          throw new AppError(
            reason.code,
            `${reason.message} Si en GTM quedó una versión llamada «${name}», no la publiques: no se comprobó.${left}`,
            { retryable: reason.retryable, cause: error }
          );
        }
      );
      operation.progress?.(3, 4, 'Comprobando la versión creada');
      let version: tagmanager_v2.Schema$ContainerVersion;
      let live: tagmanager_v2.Schema$ContainerVersion | null;
      try {
        [version, live] = await Promise.all([
          client.getVersion(property, containerVersionId),
          readLiveVersion(propertyAlias),
        ]);
        await assertVersionIsPublishable(propertyAlias, version);
      } catch (error) {
        // Sin comprobar no puede quedar en GTM como si estuviera lista.
        const isDiscarded = await client.deleteVersion(property, containerVersionId).then(
          () => true,
          () => false
        );
        const reason =
          error instanceof AppError
            ? error
            : new AppError('GTM_API_ERROR', 'No se pudo comprobar la versión creada.', { cause: error });
        const outcome = isDiscarded
          ? 'La versión se descartó.'
          : `No se pudo borrar la versión ${containerVersionId}, «${name}»: no la publiques y bórrala en GTM.`;
        throw new AppError(reason.code, `${reason.message} ${outcome}`, { retryable: reason.retryable, cause: error });
      }
      const managed = await managedKeys(propertyAlias);
      updatePropertyState(propertyAlias, (state) => {
        state.preparedVersions = [
          ...state.preparedVersions,
          { containerVersionId, name, preparedAt: new Date().toISOString() },
        ].slice(-PREPARED_KEPT);
      });
      operation.progress?.(4, 4, 'Versión lista');

      const changes = listChanges(live, version, managed, ALL_KINDS);
      const warnings = [
        `No publiques las versiones «${QA_VERSION_PREFIX}…» ni el workspace directamente: tienen activos los cambios sin aprobar.`,
      ];
      if (changes.some((item) => item.travelsAlone))
        warnings.push(
          'La versión incluye triggers o variables que cambiaron aunque su tag no: revísalos en el resumen.'
        );
      if (turnedOff.length > 0) warnings.push(`Al publicarla dejan de medir: ${turnedOff.join(', ')}.`);
      const removed = changes.filter((item) => item.change === 'removed' && !isContainerPiece(item));
      if (removed.length > 0)
        warnings.push(
          `La versión quita ${removed.map((item) => `«${item.name}»`).join(', ')}: comprueba que la persona lo pidió.`
        );
      if (untested.length > 0) warnings.push(`Cambian sin haber pasado por el QA: ${untested.join(', ')}.`);
      if (changes.some((item) => isContainerPiece(item)))
        warnings.push(
          'La versión también cambia plantillas, zonas, variables integradas o la configuración de Google: revísalas en el resumen.'
        );
      // Lo que borra el plugin deja de estar en su registro: de lo que falta no se puede decir quién lo quitó.
      if (changes.some((item) => item.change !== 'removed' && !item.managed && !isContainerPiece(item)))
        warnings.push('La versión incluye cambios hechos fuera del plugin, que no pasaron por su QA.');
      if (
        changes.some(
          (item) => item.type === 'tag' && isSdkInstallTag(version.tag?.find((tag) => tag.tagId === item.id) ?? {})
        )
      ) {
        warnings.push('La versión cambia la carga del SDK de tracking: afecta a todos los eventos que lo usan.');
      }
      const linker = version.tag?.find((tag) => tag.type === LINKER_TYPE && tag.paused !== true);
      if (linker && changes.some((item) => item.type === 'tag' && item.id === linker.tagId)) {
        warnings.push(
          `«${stripAgentPrefix(linker.name ?? 'Vinculación de conversiones')}» no se prueba por separado porque no envía datos: guarda el clic del anuncio para Ads y Floodlight.`
        );
      }
      return {
        containerPublicId: property.containerPublicId,
        containerVersionId,
        name,
        link: versionLink(property, containerVersionId),
        changes,
        ...(await describeSplit(propertyAlias, split)),
        steps: [
          `Pídeme publicar la versión ${containerVersionId} y confírmala en el diálogo.`,
          `Si prefieres hacerlo en GTM: abre el contenedor ${property.containerPublicId ?? propertyAlias} en tagmanager.google.com, ve a «Versiones», abre la ${containerVersionId}, «${name}», y elige «Publicar» en su menú.`,
          'Si la publicas en GTM, avísame cuando termine para comprobar lo publicado y actualizar el catálogo.',
        ],
        warnings,
      };
    },
    { signal: operation.signal }
  );
}

const managedTagIds = async (propertyAlias: string) =>
  (await listAgentManagedEntities(propertyAlias, 'tag')).map((item) => item.gtmEntityId);

function propertyItems(
  propertyAlias: string,
  itemIds: string[],
  latest: Map<string, { id: string; entityId: string }>
): string[] {
  const byId = new Map([...latest.values()].map((item) => [item.id, item.entityId]));
  const missing = itemIds.filter((id) => !byId.has(id));
  if (itemIds.length === 0 || missing.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `La selección no coincide con los pendientes actuales de "${propertyAlias}". Vuelve a listarlos y elige de nuevo.`
    );
  }
  return itemIds.map((id) => byId.get(id)!);
}

export interface ReleaseHistory {
  publications: Array<Omit<Publication, 'source'> & { origin: string; publishedBy: 'desconocido' }>;
  current: Publication | null;
  /** Lo último preparado y lo publicado no son la misma versión. */
  waiting: { containerVersionId: string; name: string } | null;
  note: string;
}

export async function releaseHistory(propertyAlias: string): Promise<ReleaseHistory> {
  const { current, waiting } = await syncPublished(propertyAlias);
  return {
    current,
    waiting,
    publications: propertyState(propertyAlias)
      .publications.map(({ source, ...item }) => ({
        ...item,
        origin: item.viaPlugin
          ? 'Publicada con el plugin'
          : source === 'prepared'
            ? 'Preparada con el plugin'
            : 'Publicada por fuera del plugin',
        publishedBy: 'desconocido' as const,
      }))
      .reverse(),
    note: 'Se registra lo que el plugin vio publicado al consultarlo. GTM no informa quién publicó, y una publicación entre dos consultas puede no aparecer.',
  };
}

/** Qué cambiaría volver a una versión anterior y cómo hacerlo en GTM. */
export async function explainRollback(propertyAlias: string, targetVersionId?: string) {
  const property = await getProperty(propertyAlias);
  const { live } = await syncPublished(propertyAlias);
  if (!live) throw new AppError('VALIDATION_ERROR', 'Este contenedor no tiene nada publicado.');
  // Después de revertir, la publicación anterior es la que se quiso sacar: se busca una más antigua.
  const older = (id: string) => Number(id) < Number(live.containerVersionId);
  const known = propertyState(propertyAlias)
    .publications.map((item) => item.containerVersionId)
    .filter(older);
  const target = targetVersionId ?? known.at(-1);
  if (!target)
    throw new AppError(
      'VALIDATION_ERROR',
      'No conozco una publicación anterior. Indica el número de versión al que quieres volver.'
    );
  if (target === live.containerVersionId)
    throw new AppError('VALIDATION_ERROR', `La versión ${target} ya es la publicada.`);
  const version = await getGtmClient().getVersion(property, target);
  if (version.name?.startsWith(QA_VERSION_PREFIX))
    throw new AppError(
      'VALIDATION_ERROR',
      'Esa versión se creó solo para probar y tiene cambios sin aprobar, así que no se publica.'
    );
  const wasPublished =
    (await protectedVersionIds(propertyAlias)).has(target) &&
    propertyState(propertyAlias).publications.some((item) => item.containerVersionId === target);
  return {
    from: { containerVersionId: live.containerVersionId!, name: live.name ?? null },
    to: { containerVersionId: target, name: version.name ?? null },
    link: versionLink(property, target),
    changes: listChanges(live, version, await managedKeys(propertyAlias), ALL_KINDS),
    steps: [
      `Pídeme volver a la versión ${target} y confírmala en el diálogo. Los sitios vuelven a usarla en unos minutos.`,
      `Si prefieres hacerlo en GTM: abre el contenedor ${property.containerPublicId ?? propertyAlias} en tagmanager.google.com, ve a «Versiones», abre la ${target} y elige «Publicar» en su menú.`,
      'Si lo haces en GTM, avísame cuando termine para comprobarlo y actualizar el catálogo.',
    ],
    warnings: [
      ...(wasPublished
        ? []
        : ['No consta que esa versión haya estado publicada: revísala con cuidado antes de publicarla.']),
      'Revertir en GTM no cambia el workspace: los cambios que causaron el problema siguen ahí hasta corregirlos.',
    ],
  };
}
