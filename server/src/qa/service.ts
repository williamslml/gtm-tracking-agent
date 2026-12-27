/**
 * QA completo de los pendientes: crea una versión de prueba, la abre en el navegador con
 * el entorno `latest` y reintenta los fallos pasajeros. No publica.
 */
import { withCancellableBrowser } from '../browser/cancellable.js';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { extractTagEventName } from '../gtm/tagging-style.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { approveManually, getPendingItem, listPendingItemsForWorkspace, reopenPendingItem, type PendingItemRecord } from '../gtm/pending-items.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import { AppError } from '../lib/errors.js';
import { pause, type Operation } from '../lib/operation.js';
import { withPropertyLock } from '../lib/process-lock.js';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import { gtm_create_version } from '../mcp/tools/gtm-versions.tools.js';
import type { PendingItem } from '../store/state.js';
import { MAX_RETRIES_PER_ITEM } from './failure-classifier.js';
import { runQaCycleForItem, type QaCycleInput } from './run-qa-cycle.js';

let retryDelayMs = 30_000;
export function setRetryDelayForTests(ms: number): void {
  retryDelayMs = ms;
}

export interface QaRunItem {
  itemId: string;
  propertyAlias: string;
  entityName: string;
  status: PendingItem['qaStatus'];
  reason: string;
  attempts: number;
}

export interface QaRunReport {
  containerVersionId: string | null;
  items: QaRunItem[];
}

function requireOwn(item: PendingItem, propertyAlias: string): PendingItem {
  if (item.propertyAlias !== propertyAlias) throw new AppError('VALIDATION_ERROR', `Ese pendiente no pertenece a "${propertyAlias}".`);
  return item;
}

/** Los cerrojos se toman siempre en el mismo orden: dos sesiones no se esperan entre sí. */
function withPropertyLocks<T>(aliases: string[], run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const [first, ...rest] = [...new Set(aliases)].sort();
  return first ? withPropertyLock(first, () => withPropertyLocks(rest, run, signal), { signal }) : run();
}

export async function runQa(
  propertyAlias: string,
  options: { workspaceId?: string; itemIds?: string[] } = {},
  operation: Operation = {}
): Promise<QaRunReport> {
  const requested = options.itemIds ? await Promise.all(options.itemIds.map(async (id) => requireOwn(await getPendingItem(id), propertyAlias))) : null;
  const workspaceId = await resolveWorkspaceId(propertyAlias, options.workspaceId);
  const latest = (await listPendingItemsForWorkspace(propertyAlias, workspaceId)).filter((item) => item.entityType === 'tag');
  if (requested) {
    const outdated = requested.filter((item) => !latest.some((other) => other.id === item.id));
    if (outdated.length > 0) {
      throw new AppError('VALIDATION_ERROR', `Estos pendientes ya fueron reemplazados o son de otro workspace: ${outdated.map((item) => item.entityName).join(', ')}. Vuelve a listarlos.`);
    }
  }
  // Pedido por su nombre se repite siempre; sin elegir, lo que todavía no está aprobado.
  const items = requested ?? latest.filter((item) => item.qaStatus !== 'approved' && item.qaStatus !== 'paused');
  if (items.length === 0) return { containerVersionId: null, items: [] };

  const contracts = new Map(await Promise.all(items.map(async (item) => [item.id, await findConfirmedContractForItem(item.id)] as const)));
  const partners = [...contracts.values()].flatMap((contract) => (contract ? [contract.emitterProperty, contract.receiverProperty] : []));

  return withPropertyLocks(
    [propertyAlias, ...partners],
    async () => {
      operation.progress?.(0, items.length, 'Creando la versión de prueba');
      const stamp = `${QA_VERSION_PREFIX}${Date.now()}`;
      // Mientras se esperaba el turno, otra corrida pudo cambiar el workspace: los pendientes lo siguen.
      const { workspaceId: currentWorkspaceId } = await getPendingItem(items[0]!.id);
      const { containerVersionId } = await gtm_create_version(propertyAlias, currentWorkspaceId, stamp);
      const pairedVersions = new Map<string, string>([[propertyAlias, containerVersionId]]);
      const report = new Map<string, QaRunItem>();
      const covered = new Set<string>();
      for (const [index, item] of items.entries()) {
        if (covered.has(item.id)) continue;
        operation.signal?.throwIfAborted();
        let pairedItem: QaCycleInput['pairedItem'];
        const contract = contracts.get(item.id);
        if (contract) {
          const isEmitter = contract.emitterItemId === item.id;
          const partner = isEmitter ? contract.receiverProperty : contract.emitterProperty;
          const partnerItem = (isEmitter ? contract.receiverItemId : contract.emitterItemId)!;
          if (!pairedVersions.has(partner)) {
            pairedVersions.set(partner, (await gtm_create_version(partner, await resolveWorkspaceId(partner), stamp)).containerVersionId);
          }
          pairedItem = { propertyAlias: partner, pendingItemId: partnerItem, containerVersionId: pairedVersions.get(partner)! };
          // La prueba cruzada resuelve los dos lados a la vez.
          covered.add(partnerItem);
        }
        for (let attempt = 1; ; attempt++) {
          // Cada intento prueba los dos lados: el resultado de ambos sale siempre de la misma pasada.
          await reopenPendingItem(item.id);
          if (pairedItem) await reopenPendingItem(pairedItem.pendingItemId);
          operation.progress?.(index, items.length, `Probando ${item.entityName}${attempt > 1 ? ` (intento ${attempt} de ${MAX_RETRIES_PER_ITEM})` : ''}`);
          const { classification } = await withCancellableBrowser('qa', operation.signal, () =>
            runQaCycleForItem({ propertyAlias, pendingItemId: item.id, containerVersionId, attempt, pairedItem, signal: operation.signal })
          );
          const partner = pairedItem ? await getPendingItem(pairedItem.pendingItemId) : null;
          if (classification.action === 'retry' || (partner?.qaStatus === 'pending' && attempt < MAX_RETRIES_PER_ITEM)) {
            await pause(retryDelayMs, operation.signal);
            continue;
          }
          const saved = await getPendingItem(item.id);
          for (const tested of partner ? [saved, partner] : [saved]) {
            const { reason } = tested.lastQaResult as { reason: string };
            report.set(tested.id, { itemId: tested.id, propertyAlias: tested.propertyAlias, entityName: tested.entityName, status: tested.qaStatus, reason, attempts: attempt });
          }
          break;
        }
      }
      operation.progress?.(items.length, items.length, 'QA terminado');
      return { containerVersionId, items: [...report.values()] };
    },
    operation.signal
  );
}

/** Comprueba que se pueda aprobar a mano y describe qué configuración se probó. */
export async function describeBlockedItem(propertyAlias: string, itemId: string): Promise<{ item: PendingItemRecord; fingerprint: string; summary: string }> {
  const item = requireOwn(await getPendingItem(itemId), propertyAlias);
  if (item.qaStatus !== 'manual_required') {
    throw new AppError('VALIDATION_ERROR', 'Solo se aprueba a mano un evento que el QA no pudo probar porque el sitio lo bloqueó.');
  }
  const { tags, triggers, variables, templates } = await readWorkspace(getGtmClient(), await getProperty(propertyAlias), item.workspaceId);
  const content = { tag: tags, trigger: triggers, variable: variables, customTemplate: templates };
  const fingerprint = testedFingerprint(content, item.entityId);
  const tag = tags.find((candidate) => candidate.tagId === item.entityId);
  if (!fingerprint || !tag) throw new AppError('GTM_NOT_FOUND', `"${item.entityName}" ya no está en el workspace.`);
  if (fingerprint !== item.testedFingerprint) {
    throw new AppError('VALIDATION_ERROR', `"${item.entityName}" cambió después de la prueba. Corre el QA otra vez antes de aprobarlo.`);
  }
  const firesOn = triggers.filter((trigger) => tag.firingTriggerId?.includes(trigger.triggerId ?? '')).map((trigger) => trigger.name);
  const summary = [
    `Evento: ${extractTagEventName(tag) ?? item.qaSpec?.expectedEvent ?? 'sin nombre'}`,
    `Tipo de tag: ${tag.type ?? 'desconocido'}`,
    `Se activa con: ${firesOn.join(', ') || 'sin trigger'}`,
    `Página: ${item.qaSpec?.baseUrl ?? 'sin página'}`,
  ].join('\n');
  return { item, fingerprint, summary };
}

/** Quien llama ya obtuvo la confirmación y la nota de la persona. Vuelve a comprobar que nada haya cambiado mientras respondía. */
export async function approveBlockedItem(propertyAlias: string, itemId: string, note: string, approvedBy: string): Promise<void> {
  if (!note.trim()) throw new AppError('VALIDATION_ERROR', 'Falta la nota que explica cómo se comprobó.');
  await withPropertyLock(propertyAlias, async () => {
    const { fingerprint } = await describeBlockedItem(propertyAlias, itemId);
    if (!(await approveManually(itemId, note.trim(), approvedBy, fingerprint))) {
      throw new AppError('VALIDATION_ERROR', 'Ese evento ya se resolvió desde otra sesión.');
    }
  });
}
