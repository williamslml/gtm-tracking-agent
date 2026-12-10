/**
 * Aprobación es una cola de publicación por estado actual, no una predicción
 * de diff: el filtro de la cola
 * (`isReadyForApprovalQueue`) ya garantiza que todo lo que se ve acá está
 * listo para publicarse — por eso no existe un concepto de "bloqueado", solo
 * el estado real de cada entidad (agregado/editado/eliminado/pausado).
 */
import type { GtmEntity, PendingItem } from './types';

export function isPausedTag(entity: GtmEntity): boolean {
  return entity.entityType === 'tag' && (entity.raw as { paused?: boolean } | undefined)?.paused === true;
}

/** Sin pending item o QA aprobado sin rechazo humano → publicable (mismo criterio que el backend, ya exportada para el filtro de Aprobación). */
export function isApprovedForPublish(item: PendingItem | undefined): boolean {
  return item === undefined || (item.qaStatus === 'approved' && !item.rejectedAt);
}

/**
 * Predicado del filtro de Aprobación (cola de publicación, no diff): de
 * Agregados/Modificados entra una entidad sólo si está lista para
 * publicarse. El QA sólo aplica a tags — triggers/variables nunca tuvieron
 * pending item propio y pasan directo.
 */
export function isReadyForApprovalQueue(entity: GtmEntity, pendingItem: PendingItem | undefined): boolean {
  return entity.entityType !== 'tag' || isApprovedForPublish(pendingItem);
}

export type ApprovalTab = 'added' | 'modified' | 'removed';

export interface StateLabel {
  label: string;
  variant: 'success' | 'info' | 'warning' | 'destructive';
}

/** Único vocabulario de estado, consumido por el panel de Aprobación y el popup de publicar (badge + icono los arma cada componente, mismo texto/color acá). */
const TAB_STATE_LABEL: Record<ApprovalTab, StateLabel> = {
  added: { label: 'Agregado', variant: 'success' },
  modified: { label: 'Modificado', variant: 'info' },
  removed: { label: 'Eliminado', variant: 'destructive' },
};

export function bucketStateLabel(tab: ApprovalTab): StateLabel {
  return TAB_STATE_LABEL[tab];
}

/** Estado real de un tag: pausado (estado real de GTM, se pidió por chat) manda sobre agregado/editado/eliminado. */
export function entityStateLabel(entity: GtmEntity, tab: ApprovalTab): StateLabel {
  return isPausedTag(entity) ? { label: 'Pausado', variant: 'warning' } : TAB_STATE_LABEL[tab];
}
