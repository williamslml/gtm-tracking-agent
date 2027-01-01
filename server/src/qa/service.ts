/**
 * QA completo de los pendientes: crea una versión de prueba, la abre en el navegador con
 * el entorno `latest` y reintenta los fallos pasajeros. No publica.
 */
import { withCancellableBrowser } from '../browser/cancellable.js';
import { closeQaSession } from '../browser/sessions.js';
import { testedFingerprint } from '../catalog/config-fingerprint.js';
import { getGtmClient, getProperty } from '../gtm/client.js';
import { extractTagEventName } from '../gtm/tagging-style.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { getContainerRole } from '../gtm/container-roles.js';
import { readLiveVersion } from '../catalog/published.js';
import { toSnakeCase } from '../browser/datalayer.js';
import {
  approveManually,
  clearRejection,
  currentEvidence,
  getPendingItem,
  listLatestTagItems,
  listPendingItemsForWorkspace,
  type PendingItemRecord,
} from '../gtm/pending-items.js';
import { QA_VERSION_PREFIX } from '../gtm/versions.js';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import { dialogText, nameList } from '../lib/dialog.js';
import { AppError, type AppErrorCode } from '../lib/errors.js';
import { pause, type Operation } from '../lib/operation.js';
import { withPropertyLock, withPropertyLocks } from '../lib/process-lock.js';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import { visitedUrls } from '../mcp/sites.js';
import { gtm_create_version } from '../mcp/tools/gtm-versions.tools.js';
import type { PendingItem } from '../store/state.js';
import type { TestEvidence } from './evidence-types.js';
import { MAX_RETRIES_PER_ITEM, retryDelay } from './failure-classifier.js';
import { createQaReads, runQaCycleForItem, type QaCycleInput } from './run-qa-cycle.js';

let fixedDelayMs: number | null = null;
export function setRetryDelayForTests(ms: number | null): void {
  fixedDelayMs = ms;
}

export interface QaRunItem {
  itemId: string;
  propertyAlias: string;
  entityName: string;
  status: PendingItem['qaStatus'];
  reason: string;
  attempts: number;
  /** Lo que salió en esta prueba, con la ruta de cada captura. */
  evidence?: TestEvidence[];
}

export interface QaRunReport {
  containerVersionId: string | null;
  items: QaRunItem[];
  /** Los que no se llegaron a probar: conservan el estado que tenían. */
  notTested?: Array<{ itemId: string; entityName: string; reason: string }>;
}

/** Un fallo de estos se repetiría con cada pendiente. */
const STOPS_THE_RUN: ReadonlySet<AppErrorCode> = new Set([
  'GTM_QUOTA_EXCEEDED',
  'GTM_PERMISSION_DENIED',
  'CREDENTIALS_UNREADABLE',
  'CONFIG_ERROR',
]);

function requireOwn(item: PendingItem, propertyAlias: string): PendingItem {
  if (item.propertyAlias !== propertyAlias)
    throw new AppError('VALIDATION_ERROR', `Ese pendiente no pertenece a "${propertyAlias}".`);
  return item;
}

/** El constructor que crea un evento nuevo que este pendiente recibe, sin un contrato que los una. */
interface BuilderSource {
  propertyAlias: string;
  item: PendingItem;
}

/**
 * Sin publicar, el evento no está en el sitio y la prueba del distribuidor no lo ve. Solo cuenta un tag que
 * el constructor todavía no publicó: uno publicado ya envía el evento en la página.
 */
async function builderSource(
  propertyAlias: string,
  item: PendingItem,
  liveOf: typeof readLiveVersion
): Promise<BuilderSource | null> {
  const event = item.qaSpec?.expectedEvent;
  if (!event) return null;
  const role = await getContainerRole(propertyAlias).catch(() => null);
  for (const builder of role?.receivesFrom ?? []) {
    if (builder === propertyAlias) continue;
    const creators = (await listLatestTagItems(builder)).filter(
      (other) => toSnakeCase(other.qaSpec?.expectedEvent ?? '') === toSnakeCase(event)
    );
    if (creators.length === 0) continue;
    const live = await liveOf(builder);
    if (creators.some((other) => live?.tag?.some((tag) => tag.tagId === other.entityId))) return null;
    return { propertyAlias: builder, item: creators.find((other) => other.qaStatus === 'approved') ?? creators[0]! };
  }
  return null;
}

/** Los constructores sin publicar de los que reciben los pendientes que no tienen contrato. */
async function builderSources(propertyAlias: string, items: PendingItem[]): Promise<Map<string, BuilderSource>> {
  const sources = new Map<string, BuilderSource>();
  const read = new Map<string, ReturnType<typeof readLiveVersion>>();
  const liveOf = (alias: string) => read.get(alias) ?? read.set(alias, readLiveVersion(alias)).get(alias)!;
  for (const item of items) {
    if (await findConfirmedContractForItem(item.id)) continue;
    const source = await builderSource(propertyAlias, item, liveOf);
    if (source) sources.set(item.id, source);
  }
  return sources;
}

const CANCELLED = new AppError('VALIDATION_ERROR', 'Se canceló antes de probarlo.');

/** Las otras propiedades en las que probar estos pendientes crea una versión de prueba, y las direcciones que se abren. */
export async function qaReach(
  propertyAlias: string,
  itemIds: readonly string[]
): Promise<{ partners: string[]; urls: string[] }> {
  const items = await Promise.all(itemIds.map(getPendingItem));
  const contracts = await Promise.all(itemIds.map(findConfirmedContractForItem));
  const sources = await builderSources(propertyAlias, items);
  const paired = contracts.flatMap((contract) => [contract?.emitterItemId, contract?.receiverItemId]);
  const others = await Promise.all(paired.filter((id): id is string => Boolean(id)).map(getPendingItem));
  return {
    partners: [
      ...new Set([
        ...contracts.flatMap((contract) => (contract ? [contract.emitterProperty, contract.receiverProperty] : [])),
        ...[...sources.values()]
          .filter((source) => source.item.qaStatus === 'approved')
          .map((source) => source.propertyAlias),
      ]),
    ],
    urls: [...items, ...others, ...[...sources.values()].map((source) => source.item)].flatMap(({ qaSpec }) =>
      qaSpec ? visitedUrls(qaSpec.baseUrl, qaSpec.interactions) : []
    ),
  };
}

export async function runQa(
  propertyAlias: string,
  options: { workspaceId?: string; itemIds?: string[] } = {},
  operation: Operation = {}
): Promise<QaRunReport> {
  const requested = options.itemIds
    ? await Promise.all(options.itemIds.map(async (id) => requireOwn(await getPendingItem(id), propertyAlias)))
    : null;
  const workspaceId = await resolveWorkspaceId(propertyAlias, options.workspaceId);
  const latest = (await listPendingItemsForWorkspace(propertyAlias, workspaceId)).filter(
    (item) => item.entityType === 'tag'
  );
  if (requested) {
    const outdated = requested.filter((item) => !latest.some((other) => other.id === item.id));
    if (outdated.length > 0) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Estos pendientes ya fueron reemplazados o son de otro workspace: ${outdated.map((item) => item.entityName).join(', ')}. Vuelve a listarlos.`
      );
    }
  }
  // Pedido por su ID se repite siempre; sin elegir, lo que todavía no está aprobado o dejó de estarlo. Lo rechazado espera a que lo pidan.
  const candidates = latest.filter((item) => item.rejectedAt === null);
  const outdatedIds = requested ? new Set<string>() : await withOutdatedEvidence(propertyAlias, candidates);
  const items = requested ?? candidates.filter((item) => outdatedIds.has(item.id) || item.qaStatus !== 'approved');
  if (items.length === 0) return { containerVersionId: null, items: [] };

  const contracts = new Map(
    await Promise.all(items.map(async (item) => [item.id, await findConfirmedContractForItem(item.id)] as const))
  );
  const sources = await builderSources(propertyAlias, items);
  const partners = [...contracts.values()].flatMap((contract) =>
    contract ? [contract.emitterProperty, contract.receiverProperty] : []
  );
  partners.push(
    ...[...sources.values()]
      .filter((source) => source.item.qaStatus === 'approved')
      .map((source) => source.propertyAlias)
  );

  return withPropertyLocks(
    [propertyAlias, ...partners],
    async () => {
      operation.progress?.(0, items.length, 'Creando la versión de prueba');
      const stamp = `${QA_VERSION_PREFIX}${Date.now()}`;
      // Mientras se esperaba el turno, otra corrida pudo cambiar el workspace: los pendientes lo siguen.
      const { workspaceId: currentWorkspaceId } = await getPendingItem(items[0]!.id);
      const { containerVersionId } = await gtm_create_version(propertyAlias, currentWorkspaceId, stamp);
      const createdAt = Date.now();
      const reads = createQaReads();
      const pairedVersions = new Map<string, string>([[propertyAlias, containerVersionId]]);
      const report = new Map<string, QaRunItem>();
      const covered = new Set<string>();
      const versionOf = async (alias: string) => {
        const version =
          pairedVersions.get(alias) ??
          (await gtm_create_version(alias, await resolveWorkspaceId(alias), stamp)).containerVersionId;
        pairedVersions.set(alias, version);
        return version;
      };
      /** La versión de prueba del constructor sirve solo si lleva la configuración que se aprobó. */
      const readySource = async ({
        propertyAlias: alias,
        item: creator,
      }: BuilderSource): Promise<QaCycleInput['source']> => {
        if (creator.qaStatus !== 'approved') return undefined;
        const containerVersionId = await versionOf(alias);
        const version = await getGtmClient().getVersion(await getProperty(alias), containerVersionId);
        if (testedFingerprint(version, creator.entityId) !== creator.approvedFingerprint) return undefined;
        return { propertyAlias: alias, pendingItemId: creator.id, containerVersionId };
      };
      const testItem = async (item: PendingItem, index: number): Promise<void> => {
        let pairedItem: QaCycleInput['pairedItem'];
        const contract = contracts.get(item.id);
        if (contract) {
          const isEmitter = contract.emitterItemId === item.id;
          const partner = isEmitter ? contract.receiverProperty : contract.emitterProperty;
          const partnerItem = (isEmitter ? contract.receiverItemId : contract.emitterItemId)!;
          pairedItem = {
            propertyAlias: partner,
            pendingItemId: partnerItem,
            containerVersionId: await versionOf(partner),
          };
          // La prueba cruzada resuelve los dos lados a la vez.
          covered.add(partnerItem);
        }
        const found = sources.get(item.id);
        const source = found ? await readySource(found) : undefined;
        const waitingFor = found && !source ? found.propertyAlias : undefined;
        for (let attempt = 1; ; attempt++) {
          operation.progress?.(
            index,
            items.length,
            `Probando ${item.entityName}${attempt > 1 ? ` (intento ${attempt} de ${MAX_RETRIES_PER_ITEM})` : ''}`
          );
          const {
            classification,
            result,
            partner: other,
          } = await withCancellableBrowser('qa', operation.signal, () =>
            runQaCycleForItem({
              propertyAlias,
              pendingItemId: item.id,
              containerVersionId,
              attempt,
              pairedItem,
              source,
              waitingFor,
              reads,
              signal: operation.signal,
            })
          );
          // Cada intento prueba los dos lados: el resultado de ambos sale siempre de la misma pasada.
          const again = [classification, other].filter((side) => side?.action === 'retry');
          if (again.length > 0) {
            await closeQaSession(result.sessionId);
            const delays = again.map((side) =>
              retryDelay(side!.category, attempt, Date.now() - createdAt, Boolean(pairedItem ?? source))
            );
            await pause(fixedDelayMs ?? Math.max(...delays), operation.signal);
            continue;
          }
          const partner = pairedItem ? await getPendingItem(pairedItem.pendingItemId) : null;
          if (requested) await clearRejection(item.id);
          const saved = await getPendingItem(item.id);
          for (const tested of partner ? [saved, partner] : [saved]) {
            const { reason } = tested.lastQaResult as { reason: string };
            report.set(tested.id, {
              itemId: tested.id,
              propertyAlias: tested.propertyAlias,
              entityName: tested.entityName,
              status: tested.qaStatus,
              reason,
              attempts: attempt,
              ...(tested.evidence ? { evidence: tested.evidence } : {}),
            });
          }
          return;
        }
      };
      const failed = new Map<string, { item: PendingItem; error: unknown }>();
      let stop: unknown;
      for (const [index, item] of items.entries()) {
        if (covered.has(item.id)) continue;
        // Al cancelar a mitad se devuelve lo que ya se probó: quien llama lo anota.
        if (operation.signal?.aborted) {
          if (report.size === 0) operation.signal.throwIfAborted();
          stop = CANCELLED;
        }
        if (stop === undefined) {
          try {
            await testItem(item, index);
            continue;
          } catch (error) {
            if (operation.signal?.aborted) {
              if (report.size === 0) throw error;
              failed.set(item.id, { item, error: CANCELLED });
              continue;
            }
            if (error instanceof AppError && STOPS_THE_RUN.has(error.code)) stop = error;
            failed.set(item.id, { item, error });
            continue;
          }
        }
        failed.set(item.id, { item, error: stop });
      }
      // Sin ningún resultado no hay nada que conservar: se dice el error.
      const [first] = failed.values();
      if (first && report.size === 0) throw first.error;
      operation.progress?.(items.length, items.length, 'QA terminado');
      return {
        containerVersionId,
        items: [...report.values()],
        ...(failed.size > 0
          ? {
              notTested: [...failed.values()].map(({ item, error }) => ({
                itemId: item.id,
                entityName: item.entityName,
                reason: error instanceof AppError ? error.message : 'La prueba se cortó por un error inesperado.',
              })),
            }
          : {}),
      };
    },
    { signal: operation.signal }
  );
}

type Workspace = Awaited<ReturnType<typeof readWorkspace>>;

/** Lee cada workspace una sola vez, aunque se revisen muchos pendientes. */
function workspaceReader(propertyAlias: string): (workspaceId: string) => Promise<Workspace> {
  const read = new Map<string, Promise<Workspace>>();
  return (workspaceId) => {
    const found =
      read.get(workspaceId) ??
      getProperty(propertyAlias).then((property) => readWorkspace(getGtmClient(), property, workspaceId));
    read.set(workspaceId, found);
    return found;
  };
}

/** Los aprobados cuya configuración cambió después de la prueba: su evidencia ya no vale. */
async function withOutdatedEvidence(propertyAlias: string, items: PendingItem[]): Promise<Set<string>> {
  const read = workspaceReader(propertyAlias);
  const outdated = new Set<string>();
  for (const item of items) {
    if (item.qaStatus !== 'approved' || !item.evidence?.length) continue;
    const { tags, triggers, variables, templates } = await read(item.workspaceId);
    const fingerprint = testedFingerprint(
      { tag: tags, trigger: triggers, variable: variables, customTemplate: templates },
      item.entityId
    );
    // Un tag que ya no está no se puede probar.
    if (fingerprint && currentEvidence(item, fingerprint).length === 0) outdated.add(item.id);
  }
  return outdated;
}

/** Comprueba que se pueda aprobar a mano y describe qué configuración se probó. */
export async function describeBlockedItem(
  propertyAlias: string,
  itemId: string,
  read = workspaceReader(propertyAlias)
): Promise<{ item: PendingItemRecord; fingerprint: string; summary: string }> {
  const item = requireOwn(await getPendingItem(itemId), propertyAlias);
  if (item.qaStatus !== 'manual_required') {
    throw new AppError('VALIDATION_ERROR', 'Solo se aprueba a mano un evento que el QA no pudo comprobar.');
  }
  const { tags, triggers, variables, templates } = await read(item.workspaceId);
  const content = { tag: tags, trigger: triggers, variable: variables, customTemplate: templates };
  const fingerprint = testedFingerprint(content, item.entityId);
  const tag = tags.find((candidate) => candidate.tagId === item.entityId);
  if (!fingerprint || !tag) throw new AppError('GTM_NOT_FOUND', `"${item.entityName}" ya no está en el workspace.`);
  if (fingerprint !== item.testedFingerprint) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${item.entityName}" cambió después de la prueba. Corre el QA otra vez antes de aprobarlo.`
    );
  }
  const firesOn = triggers
    .filter((trigger) => tag.firingTriggerId?.includes(trigger.triggerId ?? ''))
    .map((trigger) => trigger.name ?? '');
  // Van en un diálogo: un nombre de GTM no puede agregar líneas ni esconder el resto.
  const summary = [
    `Evento: ${dialogText(extractTagEventName(tag) ?? item.qaSpec?.expectedEvent ?? 'sin nombre', 80)}`,
    `Tipo de tag: ${dialogText(tag.type ?? 'desconocido')}`,
    `Se activa con: ${nameList(firesOn) || 'sin trigger'}`,
    `Página: ${dialogText(item.qaSpec?.baseUrl ?? 'sin página', 120)}`,
  ].join('\n');
  return { item, fingerprint, summary };
}

export interface ExcludedApproval {
  itemId: string;
  entityName: string | null;
  reason: string;
}

async function excludedApproval(propertyAlias: string, itemId: string, error: unknown): Promise<ExcludedApproval> {
  // De un pendiente de otra propiedad no se dice ni el nombre.
  const entityName = await getPendingItem(itemId).then(
    (item) => (item.propertyAlias === propertyAlias ? item.entityName : null),
    () => null
  );
  return {
    itemId,
    entityName,
    reason: error instanceof AppError ? error.message : 'No se pudo revisar en GTM. Vuelve a intentarlo.',
  };
}

/** Separa los que se pueden aprobar a mano de los que no, con el motivo. */
export async function describeBlockedItems(propertyAlias: string, itemIds: readonly string[]) {
  const read = workspaceReader(propertyAlias);
  const ready: Array<{ itemId: string; entityName: string; summary: string; fingerprint: string }> = [];
  const excluded: ExcludedApproval[] = [];
  for (const itemId of new Set(itemIds)) {
    try {
      const { item, summary, fingerprint } = await describeBlockedItem(propertyAlias, itemId, read);
      ready.push({ itemId, entityName: item.entityName, summary, fingerprint });
    } catch (error) {
      excluded.push(await excludedApproval(propertyAlias, itemId, error));
    }
  }
  return { ready, excluded };
}

async function approve(
  propertyAlias: string,
  itemId: string,
  note: string,
  approvedBy: string,
  read: ReturnType<typeof workspaceReader>,
  shown: string
): Promise<string> {
  const { item, fingerprint } = await describeBlockedItem(propertyAlias, itemId, read);
  if (fingerprint !== shown) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${item.entityName}" cambió mientras respondías. Vuelve a pedir la aprobación.`
    );
  }
  if (!(await approveManually(itemId, note, approvedBy, fingerprint))) {
    throw new AppError('VALIDATION_ERROR', 'Ese evento ya se resolvió desde otra sesión.');
  }
  return item.entityName;
}

const requireNote = (note: string): string => {
  if (!note.trim()) throw new AppError('VALIDATION_ERROR', 'Falta la nota que explica cómo se comprobó.');
  return note.trim();
};

/**
 * Quien llama ya obtuvo la confirmación y la nota de la persona, la misma para todos. Vuelve a comprobar que nada haya
 * cambiado mientras respondía: si uno ya no se puede, los demás siguen.
 */
export async function approveBlockedItems(
  propertyAlias: string,
  items: ReadonlyArray<{ itemId: string; fingerprint: string }>,
  note: string,
  approvedBy: string
) {
  const clean = requireNote(note);
  return withPropertyLock(propertyAlias, async () => {
    const read = workspaceReader(propertyAlias);
    const approved: Array<{ itemId: string; entityName: string }> = [];
    const excluded: ExcludedApproval[] = [];
    for (const { itemId, fingerprint } of items) {
      try {
        approved.push({
          itemId,
          entityName: await approve(propertyAlias, itemId, clean, approvedBy, read, fingerprint),
        });
      } catch (error) {
        excluded.push(await excludedApproval(propertyAlias, itemId, error));
      }
    }
    return { approved, excluded };
  });
}
