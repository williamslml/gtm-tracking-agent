/**
 * Cantidad para los badges numéricos de "Pendientes"/"Aprobación" en el
 * sidebar (pedido explícito del usuario: "debe tener un badge de cantidad
 * si tiene 1 o mas items, si no no debe aparecer"). Funciones puras, sin
 * fetch ni React — el wiring vive en `hooks/use-sidebar-badge-counts.ts`.
 */
import { buildApprovalTabs } from './approval-buckets';
import type { PendingItem, WorkspaceDiff } from './types';

/** Mismo criterio que `isContextQaEligible` (pending-filter-chips.tsx): el item todavía necesita una acción de QA, no está ya resuelto (aprobado o sin novedad). */
export function needsQaAction(item: PendingItem): boolean {
  return item.qaStatus === 'pending' || item.qaStatus === 'in_review' || item.qaStatus === 'manual_required' || item.rejectedAt != null;
}

export function countPendingNeedingAction(items: readonly PendingItem[]): number {
  return items.filter(needsQaAction).length;
}

/**
 * Cuántas filas muestra la cola de Aprobación para esa propiedad: el mismo
 * cálculo que usa el panel (`buildApprovalTabs`). Antes se contaba cada
 * entidad por separado, y los triggers y variables que van dentro de la fila
 * de su tag sumaban de más, así que el número del menú no coincidía con la lista.
 */
export function countReadyForApproval(diff: WorkspaceDiff, items: readonly PendingItem[]): number {
  const { allTab } = buildApprovalTabs({ alias: '', diff, pendingItems: [...items] }, null);
  return allTab.contexts.length + allTab.otherChanges.length;
}
