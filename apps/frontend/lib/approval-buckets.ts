/**
 * Arma los buckets de la cola de publicación (Agregados, Modificados, Eliminados) a partir del diff y los pendientes.
 */
import { computeEntityDiff } from './entity-diff';
import { isReadyForApprovalQueue } from './publish-outcome';
import { buildTagContexts, taggedWithProperty, visibleOtherChanges, type ApprovalGroupRow, type OrphanEntry, type TagContext, type TagContexts } from './tag-context';
import type { GtmEntity, PendingItem, WorkspaceDiff } from './types';
import { entityKey } from './entity-type';

/**
 * Resultado de un bucket (Agregados/Modificados/Eliminados) listo para
 * renderizar: `contexts` (tags) y `otherChanges` (huérfanas/referencias
 * quitadas) ya resueltos. En la vista de una sola propiedad viene 1:1 de
 * `buildTagContexts`+`visibleOtherChanges`; en "Todos" es la fusión de las 2
 * propiedades activas, cada fila ya marcada con su `propertyAlias`.
 */
export interface ApprovalBucketView {
  contexts: TagContext[];
  otherChanges: OrphanEntry[];
}

interface ApprovalBuckets {
  addedContexts: TagContexts;
  modifiedContexts: TagContexts;
  removedContexts: TagContexts;
}

/** De un diff+pendingItems de UNA propiedad, arma los 3 buckets de la cola de publicación (mismo criterio de siempre: QA aprobado o sin pending item). */
export function computeApprovalBuckets(diff: WorkspaceDiff, pendingItems: PendingItem[] | undefined): ApprovalBuckets {
  const pendingByEntity = new Map((pendingItems ?? []).map((item) => [entityKey(item), item]));
  const pendingOf = (entity: GtmEntity) => pendingByEntity.get(entityKey(entity));
  const { added, modified, removed } = computeEntityDiff(diff.live, diff.workspace);
  const addedForApproval = added.filter((entity) => isReadyForApprovalQueue(entity, pendingOf(entity)));
  const modifiedForApproval = modified.filter((entity) => isReadyForApprovalQueue(entity, pendingOf(entity)));
  const toRows = (entities: GtmEntity[]): ApprovalGroupRow[] => entities.map((entity) => ({ entity, pendingItem: pendingOf(entity) }));
  return {
    addedContexts: buildTagContexts(toRows(addedForApproval)),
    modifiedContexts: buildTagContexts(toRows(modifiedForApproval)),
    removedContexts: buildTagContexts(toRows(removed)),
  };
}

/**
 * Fusiona el mismo bucket de 2 propiedades para la vista "Todos" — cada
 * `visibleOtherChanges` corre con el diff DE SU PROPIA propiedad (resolver
 * quién es huérfano depende del workspace de esa propiedad, nunca del de la
 * otra). Sin `secondary`, pasa la propiedad única sin marcar (vista normal,
 * sin columna "Propiedad" ni prefijo en las keys).
 */
export function mergeApprovalTab(
  primary: TagContexts,
  primaryAlias: string,
  primaryDiff: WorkspaceDiff,
  secondary: { data: TagContexts; alias: string; diff: WorkspaceDiff } | null
): ApprovalBucketView {
  if (!secondary) {
    return { contexts: primary.contexts, otherChanges: visibleOtherChanges(primary, primaryDiff) };
  }
  const taggedPrimary = taggedWithProperty(primary, primaryAlias);
  const taggedSecondary = taggedWithProperty(secondary.data, secondary.alias);
  return {
    contexts: [...taggedPrimary.contexts, ...taggedSecondary.contexts],
    otherChanges: [
      ...visibleOtherChanges(taggedPrimary, primaryDiff),
      ...visibleOtherChanges(taggedSecondary, secondary.diff),
    ],
  };
}

/** Una propiedad con su diff y sus pendientes, entrada de `buildApprovalTabs`. */
export interface ApprovalSource {
  alias: string;
  diff: WorkspaceDiff;
  pendingItems: PendingItem[] | undefined;
}

export interface ApprovalTabs {
  addedTab: ApprovalBucketView;
  modifiedTab: ApprovalBucketView;
  removedTab: ApprovalBucketView;
  allTab: ApprovalBucketView;
}

/**
 * Los 3 buckets de la cola (fusionados con la 2da propiedad en la vista
 * "Todos" cuando `secondary` llega) más el chip "Todos": UNA sola tabla con
 * los 3 buckets (pedido explícito, antes eran 3 tablas separadas apiladas).
 * Cada fila de "Todos" lleva `bucket` marcado con su origen para que el badge
 * de Estado (Agregado/Editado/Eliminado) sea el correcto por fila, no uno solo
 * para toda la tabla.
 */
export function buildApprovalTabs(primary: ApprovalSource, secondary: ApprovalSource | null): ApprovalTabs {
  const buckets = computeApprovalBuckets(primary.diff, primary.pendingItems);
  const secondaryBuckets = secondary ? computeApprovalBuckets(secondary.diff, secondary.pendingItems) : null;
  const tab = (key: keyof ApprovalBuckets) =>
    mergeApprovalTab(
      buckets[key],
      primary.alias,
      primary.diff,
      secondary && secondaryBuckets ? { data: secondaryBuckets[key], alias: secondary.alias, diff: secondary.diff } : null
    );
  const addedTab = tab('addedContexts');
  const modifiedTab = tab('modifiedContexts');
  const removedTab = tab('removedContexts');
  const allTab: ApprovalBucketView = {
    contexts: [
      ...addedTab.contexts.map((context) => ({ ...context, bucket: 'added' as const })),
      ...modifiedTab.contexts.map((context) => ({ ...context, bucket: 'modified' as const })),
      ...removedTab.contexts.map((context) => ({ ...context, bucket: 'removed' as const })),
    ],
    otherChanges: [
      ...addedTab.otherChanges.map((entry) => ({ ...entry, row: { ...entry.row, bucket: 'added' as const } })),
      ...modifiedTab.otherChanges.map((entry) => ({ ...entry, row: { ...entry.row, bucket: 'modified' as const } })),
      ...removedTab.otherChanges.map((entry) => ({ ...entry, row: { ...entry.row, bucket: 'removed' as const } })),
    ],
  };
  return { addedTab, modifiedTab, removedTab, allTab };
}
