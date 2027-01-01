/** Pendientes de QA, en el estado local (`store/state.ts`). */
import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';
import { readState, updateState, type PendingItem, type QaStatus } from '../store/state.js';
import type { TestEvidence } from '../qa/evidence-types.js';
import type { DiscoveryScreenshot, EntityRef, QASpec } from './types.js';

export type PendingItemQaStatus = QaStatus;
export type PendingItemRecord = PendingItem;

/** Intentos ya reemplazados de una misma prueba que se guardan. */
const MAX_REPLACED = 5;

/** El más reciente primero; con la misma hora, el último registrado. */
const newestFirst = (items: PendingItem[]) =>
  [...items].reverse().sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));

export async function registerPendingItem(
  propertyAlias: string,
  workspaceId: string,
  entity: EntityRef,
  qaSpec: QASpec,
  parameterDescriptions?: Record<string, string>,
  discoveryScreenshot?: DiscoveryScreenshot | null,
  extra: Pick<PendingItem, 'requirementId' | 'parameterValues' | 'isBase'> = {}
): Promise<{ id: string }> {
  const id = randomUUID();
  updateState((state) => {
    // La prueba nueva reemplaza a la anterior también en el contrato: sin eso, el evento dejaría de probarse con las dos propiedades.
    const replaced = new Set(
      state.pendingItems
        .filter(
          (item) =>
            item.propertyAlias === propertyAlias &&
            item.entityType === entity.entityType &&
            item.entityId === entity.entityId
        )
        .map((item) => item.id)
    );
    // Probar de nuevo lo mismo no lo saca de su requerimiento.
    const previous = state.pendingItems.find((item) => replaced.has(item.id) && item.requirementId);
    const requirementId = extra.requirementId ?? previous?.requirementId;
    const parameterValues = extra.parameterValues ?? previous?.parameterValues;
    for (const contract of state.contracts) {
      if (contract.emitterItemId && replaced.has(contract.emitterItemId)) contract.emitterItemId = id;
      if (contract.receiverItemId && replaced.has(contract.receiverItemId)) contract.receiverItemId = id;
    }
    // Los intentos sin aprobar de la misma prueba no crecen sin fin: quedan los últimos, para poder decir que
    // uno ya fue reemplazado. Lo aprobado, lo rechazado y lo ligado a un requerimiento se conserva siempre.
    const old = state.pendingItems
      .filter(
        (item) =>
          replaced.has(item.id) &&
          item.workspaceId === workspaceId &&
          item.requirementId === undefined &&
          item.qaStatus !== 'approved' &&
          item.rejectedAt === null &&
          item.qaSpec?.expectedEvent === qaSpec.expectedEvent
      )
      .slice(0, -MAX_REPLACED);
    state.pendingItems = state.pendingItems.filter((item) => !old.includes(item));
    state.pendingItems.push({
      id,
      propertyAlias,
      workspaceId,
      entityType: entity.entityType,
      entityId: entity.entityId,
      entityName: entity.entityName,
      requestedAt: new Date().toISOString(),
      qaStatus: 'pending',
      qaSpec,
      lastQaResult: null,
      approvedFingerprint: null,
      testedFingerprint: null,
      parameterDescriptions: parameterDescriptions ?? null,
      rejectedAt: null,
      rejectedNote: null,
      reviewedAt: null,
      manualApprovalNote: null,
      manualApprovedBy: null,
      manualApprovedAt: null,
      discoveryScreenshot: discoveryScreenshot ?? null,
      ...(extra.isBase !== undefined ? { isBase: extra.isBase } : {}),
      ...(requirementId ? { requirementId } : {}),
      ...(parameterValues ? { parameterValues } : {}),
    });
  });
  return { id };
}

export async function getPendingItem(id: string): Promise<PendingItemRecord> {
  const item = readState().pendingItems.find((candidate) => candidate.id === id);
  if (!item) throw new AppError('VALIDATION_ERROR', `No existe el pendiente "${id}". Vuelve a listar los pendientes.`);
  return item;
}

/**
 * Guarda el resultado de una prueba, que reemplaza a la aprobación y la evidencia anteriores. Un intento que se va a
 * repetir (`pending`) todavía no es un resultado: no toca lo que ya estaba resuelto.
 */
export async function updatePendingItemQaResult(
  id: string,
  qaStatus: PendingItemQaStatus,
  lastQaResult: unknown,
  testedFingerprint: string | null = null,
  evidence?: TestEvidence[]
): Promise<void> {
  updateState((state) => {
    const item = state.pendingItems.find((candidate) => candidate.id === id);
    if (!item || (qaStatus === 'pending' && item.qaStatus !== 'pending')) return;
    const isApproved = qaStatus === 'approved';
    Object.assign(item, {
      qaStatus,
      lastQaResult,
      testedFingerprint,
      approvedFingerprint: isApproved ? testedFingerprint : null,
      reviewedAt: isApproved ? new Date().toISOString() : null,
      manualApprovalNote: null,
      manualApprovedBy: null,
      manualApprovedAt: null,
    } satisfies Partial<PendingItem>);
    if (evidence) item.evidence = evidence;
    else delete item.evidence;
  });
}

/** Quita el rechazo de un pendiente que la persona pidió probar otra vez. */
export async function clearRejection(id: string): Promise<void> {
  updateState((state) => {
    const item = state.pendingItems.find((candidate) => candidate.id === id);
    if (item) Object.assign(item, { rejectedAt: null, rejectedNote: null } satisfies Partial<PendingItem>);
  });
}

/** La evidencia vale solo para la configuración que se probó. */
export const currentEvidence = (item: PendingItem, fingerprint: string | null): TestEvidence[] =>
  (item.evidence ?? []).filter((evidence) => evidence.fingerprint === fingerprint);

export async function approveManually(
  id: string,
  note: string,
  approvedBy: string,
  approvedFingerprint: string
): Promise<boolean> {
  return updateState((state) => {
    const item = state.pendingItems.find((candidate) => candidate.id === id);
    if (item?.qaStatus !== 'manual_required' || item.testedFingerprint !== approvedFingerprint) return false;
    const now = new Date().toISOString();
    item.qaStatus = 'approved';
    item.reviewedAt = now;
    item.approvedFingerprint = approvedFingerprint;
    item.manualApprovalNote = note;
    item.manualApprovedBy = approvedBy;
    item.manualApprovedAt = now;
    return true;
  });
}

/** El último pendiente de cada entidad del workspace, sin la captura (es pesada). */
export async function listPendingItemsForWorkspace(
  propertyAlias: string,
  workspaceId: string
): Promise<PendingItemRecord[]> {
  const latest = new Map<string, PendingItemRecord>();
  for (const item of newestFirst(readState().pendingItems)) {
    if (item.propertyAlias !== propertyAlias || item.workspaceId !== workspaceId) continue;
    const key = `${item.entityType}:${item.entityId}`;
    if (!latest.has(key)) latest.set(key, { ...item, discoveryScreenshot: null });
  }
  return [...latest.values()];
}

/** El último pendiente vigente de cada tag de la propiedad, en cualquier workspace. */
export async function listLatestTagItems(propertyAlias: string): Promise<PendingItemRecord[]> {
  const latest = new Map<string, PendingItemRecord>();
  for (const item of newestFirst(readState().pendingItems)) {
    if (item.propertyAlias === propertyAlias && item.entityType === 'tag' && !latest.has(item.entityId))
      latest.set(item.entityId, item);
  }
  return [...latest.values()].filter((item) => !item.rejectedAt);
}

export async function getMostRecentPendingItemForEntity(
  propertyAlias: string,
  entityId: string
): Promise<PendingItemRecord | null> {
  return (
    newestFirst(readState().pendingItems).find(
      (item) => item.propertyAlias === propertyAlias && item.entityId === entityId
    ) ?? null
  );
}

export async function listMostRecentPendingItemsForEntities(
  propertyAlias: string,
  entityIds: readonly string[]
): Promise<Map<string, PendingItemRecord>> {
  const wanted = new Set(entityIds);
  const latest = new Map<string, PendingItemRecord>();
  for (const item of newestFirst(readState().pendingItems)) {
    if (item.propertyAlias !== propertyAlias || item.entityType !== 'tag' || !wanted.has(item.entityId)) continue;
    if (!latest.has(item.entityId)) latest.set(item.entityId, item);
  }
  return latest;
}

/** Con `workspaceId`, solo los de ese workspace: en otro, el elemento sigue igual. */
export async function discardPendingItemsForEntity(
  propertyAlias: string,
  entityId: string,
  workspaceId?: string
): Promise<number> {
  return updateState((state) => {
    const before = state.pendingItems.length;
    state.pendingItems = state.pendingItems.filter(
      (item) =>
        item.propertyAlias !== propertyAlias ||
        item.entityId !== entityId ||
        (workspaceId !== undefined && item.workspaceId !== workspaceId)
    );
    return before - state.pendingItems.length;
  });
}

export async function discardPendingItemsForWorkspace(propertyAlias: string, workspaceId: string): Promise<number> {
  return updateState((state) => {
    const before = state.pendingItems.length;
    state.pendingItems = state.pendingItems.filter(
      (item) => item.propertyAlias !== propertyAlias || item.workspaceId !== workspaceId
    );
    return before - state.pendingItems.length;
  });
}

export async function reassignPendingItemsWorkspace(
  propertyAlias: string,
  fromWorkspaceId: string,
  toWorkspaceId: string
): Promise<number> {
  return updateState((state) => {
    const moved = state.pendingItems.filter(
      (item) => item.propertyAlias === propertyAlias && item.workspaceId === fromWorkspaceId
    );
    for (const item of moved) item.workspaceId = toWorkspaceId;
    return moved.length;
  });
}

export async function getMostRecentApprovedPendingItemForEntity(
  propertyAlias: string,
  entityId: string
): Promise<PendingItemRecord | null> {
  return (
    newestFirst(readState().pendingItems).find(
      (item) =>
        item.propertyAlias === propertyAlias &&
        item.entityId === entityId &&
        item.qaStatus === 'approved' &&
        !item.rejectedAt
    ) ?? null
  );
}
