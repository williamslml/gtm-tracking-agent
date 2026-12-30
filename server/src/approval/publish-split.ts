/**
 * Qué puede quedar activo en una versión. Un tag gestionado solo pasa si su prueba
 * vale para la configuración que se va a versionar, o si es la misma que ya está publicada.
 * El resto queda en pausa: así un cambio sin probar no bloquea a los demás.
 */
import type { tagmanager_v2 } from 'googleapis';
import { testedFingerprint, type ContainerContent } from '../catalog/config-fingerprint.js';
import { readLiveVersion } from '../catalog/published.js';
import { sdkRelease } from '../config/sdk-release.js';
import { getPauseReasons, listAgentManagedEntities, stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { listMostRecentPendingItemsForEntities } from '../gtm/pending-items.js';
import { extractSdkEventName, isSdkInstallTag } from '../gtm/tagging-style.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { gtm_pause_tag, gtm_unpause_tag } from '../mcp/tools/gtm-write.tools.js';
import { propertyState, type PendingItem, type SdkCheck } from '../store/state.js';
import { sameConfiguration } from './entity-compare.js';
import { readWorkspace } from './workspace-snapshot.js';

const log = childLogger('approval.publish-split');

/** Distingue la pausa automática de la que puso una persona, que nunca se deshace sola. */
export const AUTO_PAUSE_REASON = 'El tag no pasó la validación y quedó en pausa hasta que se apruebe.';

/** «Vinculación de conversiones» no envía datos ni tiene evento: no hay un envío que probar, y sin ella Ads y Floodlight atribuyen mal. */
export const LINKER_TYPE = 'gclidw';
const NEEDS_LINKER = new Set(['awct', 'sp', 'flc', 'fls']);

export type HoldReason =
  'paused-by-person' | 'rejected' | 'qa-pending' | 'qa-outdated' | 'never-tested' | 'sdk-unchecked' | 'not-selected';

export const HOLD_REASONS: Record<HoldReason, string> = {
  'paused-by-person': 'Está en pausa y no por el plugin: actívalo si quieres incluirlo.',
  rejected: 'Se rechazó en la revisión.',
  'qa-pending': 'Todavía no pasó el QA.',
  'qa-outdated': 'Cambió después de pasar el QA: hay que probarlo otra vez.',
  'never-tested': 'Cambió y no tiene una prueba registrada.',
  'sdk-unchecked': 'Falta comprobar en el navegador que el SDK cargue.',
  'not-selected': 'No se eligió para esta versión.',
};

export function isApprovedForPublish(item: PendingItem | null, currentFingerprint: string | null): boolean {
  return (
    item !== null &&
    item.qaStatus === 'approved' &&
    item.rejectedAt === null &&
    currentFingerprint !== null &&
    item.approvedFingerprint === currentFingerprint
  );
}

export function isSdkApproved(check: SdkCheck | null, currentFingerprint: string | null): boolean {
  return (
    check !== null &&
    check.passed &&
    check.sdkVersion === sdkRelease().version &&
    check.tagFingerprint === currentFingerprint
  );
}

/** null: puede quedar activa. */
export function holdReason(input: {
  tag: tagmanager_v2.Schema$Tag;
  content: ContainerContent;
  live: ContainerContent | null;
  item: PendingItem | null;
  sdkCheck: SdkCheck | null;
}): HoldReason | null {
  const { tag, item } = input;
  const current = testedFingerprint(input.content, tag.tagId!);
  const published = input.live?.tag?.find((other) => other.tagId === tag.tagId && other.paused !== true);
  // Sin cambios frente a lo publicado: pausarlo apagaría algo que funciona.
  if (published && testedFingerprint(input.live!, tag.tagId!) === current) return null;
  if (isSdkInstallTag(tag)) return isSdkApproved(input.sdkCheck, current) ? null : 'sdk-unchecked';
  if (!item) return tag.type === LINKER_TYPE ? null : 'never-tested';
  if (item.rejectedAt !== null) return 'rejected';
  if (item.qaStatus !== 'approved') return 'qa-pending';
  return isApprovedForPublish(item, current) ? null : 'qa-outdated';
}

export interface PublishSplitEntry {
  tagId: string;
  entityName: string;
}

export interface HeldEntry extends PublishSplitEntry {
  reason: HoldReason;
  /** Hoy está publicada y activa: esta versión la apagaría. */
  isLive: boolean;
}

export interface PublishSplit {
  toPublish: PublishSplitEntry[];
  toPause: HeldEntry[];
  pausedTagIds: string[];
  /** Publicados y activos hoy, y borrados del workspace o puestos en pausa por fuera del plugin. */
  removedLive: PublishSplitEntry[];
  /** Publicados y activos hoy que el plugin no gestiona y cambian sin pasar por el QA, también por su trigger o sus variables. */
  untestedLive: PublishSplitEntry[];
  /** Con selección: tags activos que cambiaron y el plugin no gestiona. No se pueden dejar fuera. */
  unselectable: PublishSplitEntry[];
}

export async function computePublishSplit(
  propertyAlias: string,
  workspaceId: string,
  opts?: { selectedTagIds?: ReadonlySet<string> }
): Promise<PublishSplit> {
  const property = await getProperty(propertyAlias);
  const selection = opts?.selectedTagIds?.size ? opts.selectedTagIds : null;
  // Si no se puede leer lo publicado, falla: sin saberlo se podría apagar algo que funciona.
  const [managedTags, workspace, live] = await Promise.all([
    listAgentManagedEntities(propertyAlias, 'tag'),
    readWorkspace(getGtmClient(), property, workspaceId),
    readLiveVersion(propertyAlias),
  ]);
  const content: ContainerContent = {
    tag: workspace.tags,
    trigger: workspace.triggers,
    variable: workspace.variables,
    customTemplate: workspace.templates,
  };
  const managedIds = new Set(managedTags.map((tag) => tag.gtmEntityId));
  const pending = await listMostRecentPendingItemsForEntities(propertyAlias, [...managedIds]);
  const { sdkCheck } = propertyState(propertyAlias);
  const liveById = new Map((live?.tag ?? []).filter((tag) => tag.paused !== true).map((tag) => [tag.tagId!, tag]));

  const pauseReasons = await getPauseReasons(
    propertyAlias,
    workspace.tags.filter((tag) => tag.paused === true).map((tag) => tag.tagId ?? '')
  );

  // Un evento del SDK no funciona sin su motor: va con él, si pasó su comprobación.
  const sdkIsNeeded = [...(selection ?? [])].some((tagId) => {
    const tag = workspace.tags.find((item) => item.tagId === tagId);
    return (
      pending.get(tagId)?.qaSpec?.eventConfig !== undefined || (tag !== undefined && extractSdkEventName(tag) !== null)
    );
  });
  const linkerIsNeeded = workspace.tags.some(
    (tag) => selection?.has(tag.tagId ?? '') && NEEDS_LINKER.has(tag.type ?? '')
  );
  const split: PublishSplit = {
    toPublish: [],
    toPause: [],
    pausedTagIds: [],
    removedLive: [],
    untestedLive: [],
    unselectable: [],
  };
  const present = new Set(workspace.tags.map((tag) => tag.tagId));
  for (const [tagId, tag] of liveById)
    if (!present.has(tagId)) split.removedLive.push({ tagId, entityName: stripAgentPrefix(tag.name ?? tagId) });
  for (const tag of workspace.tags) {
    const tagId = tag.tagId;
    if (!tagId) continue;
    const entry = { tagId, entityName: stripAgentPrefix(tag.name ?? tagId) };
    const published = liveById.get(tagId);
    const isUnchanged =
      published !== undefined &&
      testedFingerprint(live!, tagId) === testedFingerprint(content, tagId) &&
      sameConfiguration(published, tag, ['paused', 'parentFolderId']);
    if (!managedIds.has(tagId)) {
      if (published && tag.paused === true) split.removedLive.push(entry);
      else if (published && testedFingerprint(live!, tagId) !== testedFingerprint(content, tagId))
        split.untestedLive.push(entry);
      if (selection && tag.paused !== true && !isUnchanged) split.unselectable.push(entry);
      continue;
    }
    if (tag.paused === true) split.pausedTagIds.push(tagId);
    const reason = holdReason({ tag, content, live, item: pending.get(tagId) ?? null, sdkCheck });
    if (tag.paused === true && pauseReasons[tagId] !== AUTO_PAUSE_REASON) {
      split.toPause.push({ ...entry, reason: 'paused-by-person', isLive: published !== undefined });
      continue;
    }
    const isLeftOut =
      selection !== null &&
      !selection.has(tagId) &&
      !isUnchanged &&
      !(tag.type === LINKER_TYPE && linkerIsNeeded) &&
      !(isSdkInstallTag(tag) && sdkIsNeeded);
    if (isLeftOut || reason)
      split.toPause.push({ ...entry, reason: isLeftOut ? 'not-selected' : reason!, isLive: published !== undefined });
    else split.toPublish.push(entry);
  }
  return split;
}

const quoted = (entries: PublishSplitEntry[]) =>
  entries
    .slice(0, 5)
    .map((entry) => `«${entry.entityName}»`)
    .join(', ') + (entries.length > 5 ? ` y ${entries.length - 5} más` : '');

/** Lo que hoy funciona en el sitio y esta versión apagaría, por quedar en pausa o por haberse borrado. */
export const tagsTurnedOff = (split: PublishSplit): PublishSplitEntry[] => [
  ...split.toPause.filter((entry) => entry.isLive),
  ...split.removedLive,
];

/** Comprueba antes de tocar nada que la separación no apague ni arrastre algo sin que la persona lo sepa. */
export function assertSplitIsSafe(split: PublishSplit, options: { allowPausingLive?: boolean } = {}): void {
  if (split.unselectable.length > 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se creó ninguna versión: también cambiaron tags que el plugin no gestiona (${quoted(split.unselectable)}) y no se pueden dejar fuera de una selección. Prepara la versión completa o revísalos en GTM.`
    );
  }
  const turnedOff = tagsTurnedOff(split);
  if (turnedOff.length > 0 && !options.allowPausingLive) {
    throw new AppError(
      'VALIDATION_ERROR',
      `No se creó ninguna versión: dejaría de medir tags que hoy están publicados (${quoted(turnedOff)}). Pruébalos con el QA o deshaz esos cambios. Si la persona pidió apagarlos o pidió publicar, vuelve a prepararla con allowPausingLive: el diálogo de publicar los lista antes de que lleguen al sitio.`
    );
  }
}

/** Deja activo lo aprobado y en pausa el resto. No deshace una pausa puesta por una persona. */
export async function applyPublishSplit(
  propertyAlias: string,
  workspaceId: string,
  split: PublishSplit
): Promise<void> {
  const paused = new Set(split.pausedTagIds);
  const reasons = await getPauseReasons(propertyAlias, split.pausedTagIds);
  const settled = await Promise.allSettled([
    ...split.toPause
      .filter((entry) => !paused.has(entry.tagId))
      .map((entry) => gtm_pause_tag(propertyAlias, workspaceId, entry.tagId, AUTO_PAUSE_REASON)),
    ...split.toPublish
      .filter((entry) => paused.has(entry.tagId) && reasons[entry.tagId] === AUTO_PAUSE_REASON)
      .map((entry) => gtm_unpause_tag(propertyAlias, workspaceId, entry.tagId)),
  ]);
  const failed = settled.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  if (split.toPause.length > 0)
    log.info(
      { propertyAlias, workspaceId, paused: split.toPause.length },
      'tags sin aprobar en pausa antes de versionar'
    );
}
