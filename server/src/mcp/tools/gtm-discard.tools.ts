/**
 * gtm_discard_changes: deja tags, triggers y variables como están publicados, con un solo diálogo.
 * Compara con lo publicado y no con el estado del workspace: cada prueba crea una versión, y desde ahí GTM
 * ya no informa esos cambios como pendientes ni los revierte a lo publicado.
 */
import type { tagmanager_v2 } from 'googleapis';
import { dependentsOf, usedByText } from '../../audit/impact.js';
import { sameConfiguration } from '../../approval/entity-compare.js';
import { readLiveVersion } from '../../catalog/published.js';
import { assertManaged, setPauseReason, stripAgentPrefix } from '../../gtm/attribution.js';
import { getGtmClient, getProperty, type GtmClient, type GtmPropertyRecord } from '../../gtm/client.js';
import { discardPendingItemsForEntity } from '../../gtm/pending-items.js';
import { isSdkInstallTag } from '../../gtm/tagging-style.js';
import type { EntityType } from '../../gtm/types.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { AppError } from '../../lib/errors.js';
import type { Operation } from '../../lib/operation.js';
import type { Question } from '../ask.js';
import type { FirstWrites } from '../tool.js';
import { assertCustomHtmlIsSafe, assertCustomJavaScriptIsSafe } from './gtm-tag-checks.js';

export interface DiscardRef {
  type: EntityType;
  id: string;
}

type Named = DiscardRef & { name: string };
export type DiscardProblem = Named & { reason: string };

export interface DiscardResult {
  discarded: Named[];
  excluded: DiscardProblem[];
  failed: DiscardProblem[];
}

type Entity = tagmanager_v2.Schema$Tag & tagmanager_v2.Schema$Trigger & tagmanager_v2.Schema$Variable;

interface Planned extends Named {
  published: Entity;
  /** Lo que hay en el workspace. `null` si se borró. */
  current: Entity | null;
  /** Huella de lo borrado, que GTM pide para recuperarlo. */
  fingerprint: string | undefined;
}

const LABEL: Record<EntityType, string> = { tag: 'Tag', trigger: 'Trigger', variable: 'Variable' };
/** Primero lo que otros usan: así, al recuperar un tag, su trigger y sus variables ya están. */
const ORDER: Record<EntityType, number> = { variable: 0, trigger: 1, tag: 2 };
const ID_KEY = { tag: 'tagId', trigger: 'triggerId', variable: 'variableId' } as const;
const TYPES = Object.keys(ID_KEY) as EntityType[];

const NEW_ELEMENT = 'Nunca se publicó, así que no hay a qué volver. Si sobra, bórralo con gtm_delete_elements.';
const DELETED_IN_VERSION =
  'Se borró y una versión posterior ya no lo tiene, así que GTM no lo recupera. Créalo otra vez con los valores que da gtm_explain_rollback.';
const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'GTM no respondió como se esperaba.');
const keyOf = (type: EntityType, id: string) => `${type}:${id}`;

/** Lo borrado que GTM todavía recupera, con su huella. */
function recoverable(status: tagmanager_v2.Schema$GetWorkspaceStatusResponse) {
  const deleted = new Map<string, string | undefined>();
  for (const change of status.workspaceChange ?? []) {
    if (change.changeStatus !== 'deleted') continue;
    for (const type of TYPES) {
      const entity = change[type] as Entity | undefined;
      if (entity) deleted.set(keyOf(type, String(entity[ID_KEY[type]])), entity.fingerprint ?? undefined);
    }
  }
  return deleted;
}

/** La carpeta no cambia lo que se mide: se conserva la del workspace. */
const isAsPublished = (current: Entity, published: Entity) => sameConfiguration(current, published, ['parentFolderId']);

/** Ya está publicado, pero pasa por el validador igual que todo código que se escribe. El SDK lo fija su propia herramienta. */
function assertCodeIsSafe(type: EntityType, entity: Entity): void {
  if (type === 'variable') assertCustomJavaScriptIsSafe(entity);
  if (type === 'tag' && !isSdkInstallTag(entity)) assertCustomHtmlIsSafe(entity);
}

async function restore(
  client: GtmClient,
  property: GtmPropertyRecord,
  workspaceId: string,
  { type, id, published, current: known, fingerprint }: Planned
): Promise<void> {
  const read = { tag: 'getTag', trigger: 'getTrigger', variable: 'getVariable' } as const;
  let current = known;
  if (!current) {
    await client.revertEntity(property, workspaceId, type, id, fingerprint);
    current = (await client[read[type]](property, workspaceId, id)) as Entity;
    if (isAsPublished(current, published)) return;
  }
  const body: Entity = {
    ...published,
    fingerprint: current.fingerprint,
    parentFolderId: current.parentFolderId,
  };
  if (type === 'tag') await client.updateTag(property, workspaceId, id, body);
  else if (type === 'trigger') await client.updateTrigger(property, workspaceId, id, body);
  else await client.updateVariable(property, workspaceId, id, body);
}

const isPlanned = (planned: readonly Planned[], { type, id }: { type: string; id: string }) =>
  planned.some((item) => item.type === type && item.id === id);

/** Una variable que volvería a su nombre anterior mientras algo que no se descarta la lee con el de ahora. */
const renamedInUse = (content: tagmanager_v2.Schema$ContainerVersion, planned: readonly Planned[]) =>
  planned.find(
    (item) =>
      item.type === 'variable' &&
      item.current &&
      stripAgentPrefix(item.current.name ?? '') !== stripAgentPrefix(item.published.name ?? '') &&
      dependentsOf(content, item).some((user) => !isPlanned(planned, user))
  );

export async function discardChanges(
  propertyAlias: string,
  workspaceId: string,
  elements: readonly DiscardRef[],
  {
    ask,
    firstWrites,
    operation = {},
  }: {
    ask: (question: Question) => Promise<unknown>;
    firstWrites: (...aliases: string[]) => Promise<FirstWrites | null>;
    operation?: Operation;
  }
): Promise<DiscardResult> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  const [live, status, tag, trigger, variable] = await Promise.all([
    readLiveVersion(propertyAlias),
    client.getWorkspaceStatus(property, workspaceId),
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  const byKey = (content: Pick<tagmanager_v2.Schema$ContainerVersion, EntityType>) =>
    new Map<string, Entity>(
      TYPES.flatMap((type) =>
        ((content[type] ?? []) as Entity[]).map((item) => [keyOf(type, item[ID_KEY[type]] ?? ''), item] as const)
      )
    );
  const current = byKey({ tag, trigger, variable });
  const publishedItems = byKey(live ?? {});
  const deleted = recoverable(status);

  const planned: Planned[] = [];
  const excluded: DiscardProblem[] = [];
  for (const { type, id } of new Map(elements.map((item) => [keyOf(item.type, item.id), item])).values()) {
    const key = keyOf(type, id);
    const entity = current.get(key) ?? null;
    const published = publishedItems.get(key);
    const named = { type, id, name: stripAgentPrefix(entity?.name ?? published?.name ?? id) };
    try {
      if (!entity && !published)
        throw new AppError('VALIDATION_ERROR', 'No existe en el workspace ni en lo publicado.');
      if (!published) throw new AppError('VALIDATION_ERROR', NEW_ELEMENT);
      if (entity && isAsPublished(entity, published))
        throw new AppError('VALIDATION_ERROR', 'Ya está como lo publicado.');
      if (entity) assertManaged(propertyAlias, type, id);
      else if (!deleted.has(key)) throw new AppError('VALIDATION_ERROR', DELETED_IN_VERSION);
      assertCodeIsSafe(type, published);
      planned.push({ ...named, published, current: entity, fingerprint: deleted.get(key) });
    } catch (error) {
      excluded.push({ ...named, reason: reasonOf(error) });
    }
  }
  const content = { tag, trigger, variable };
  // De a una: la que queda fuera puede leer a otra de la lista.
  for (let item = renamedInUse(content, planned); item; item = renamedInUse(content, planned)) {
    const users = usedByText(dependentsOf(content, item).filter((user) => !isPlanned(planned, user)));
    planned.splice(planned.indexOf(item), 1);
    excluded.push({
      type: item.type,
      id: item.id,
      name: item.name,
      reason: `Volvería a llamarse «${stripAgentPrefix(item.published.name ?? '')}» y esto la lee con el nombre de ahora: ${users}.`,
    });
  }
  // Sin nada que descartar no hay qué confirmar.
  if (planned.length === 0) return { discarded: [], excluded, failed: [] };
  planned.sort((a, b) => Number(!b.current) - Number(!a.current) || ORDER[a.type] - ORDER[b.type]);

  const permission = await firstWrites(propertyAlias);
  operation.signal?.throwIfAborted();
  await ask({
    message: [
      `¿Descartar los cambios de ${planned.length === 1 ? 'este elemento' : `estos ${planned.length} elementos`}? Esos cambios se pierden.`,
      [
        `${dialogText(propertyAlias)} (${containerLabel(property)})`,
        ...planned.map(
          (item) =>
            `• ${LABEL[item.type]} «${dialogText(item.name, 80)}»: ${item.current ? 'pierde lo editado' : 'estaba borrado y se recupera'}`
        ),
      ].join('\n'),
      ...(excluded.length > 0
        ? [
            [
              'Quedan como están:',
              ...excluded.map(
                (item) => `• ${LABEL[item.type]} «${dialogText(item.name, 80)}»: ${dialogText(item.reason, 200)}`
              ),
            ].join('\n'),
          ]
        : []),
      ...(permission ? [permission.text] : []),
      'Quedan como están publicados. El sitio no cambia.',
    ].join('\n\n'),
  });
  operation.signal?.throwIfAborted();
  permission?.save();

  const discarded: Named[] = [];
  const failed: DiscardProblem[] = [];
  for (const [index, plan] of planned.entries()) {
    const item: Named = { type: plan.type, id: plan.id, name: plan.name };
    // Al cancelar a mitad se cuenta lo que ya se descartó.
    if (operation.signal?.aborted) {
      failed.push(
        ...planned
          .slice(index)
          .map(({ type, id, name }) => ({ type, id, name, reason: 'Se canceló antes de descartarlo.' }))
      );
      break;
    }
    operation.progress?.(index, planned.length, 'Descartando');
    try {
      await restore(client, property, workspaceId, plan);
    } catch (error) {
      failed.push({ ...item, reason: reasonOf(error) });
      continue;
    }
    discarded.push(item);
    // Los pendientes son de tags, y GTM repite los números entre tipos.
    if (item.type === 'tag') {
      await discardPendingItemsForEntity(propertyAlias, item.id, workspaceId);
      // Si lo publicado está en pausa, el motivo sigue valiendo.
      if (plan.published.paused !== true) await setPauseReason(propertyAlias, item.id, null);
    }
  }
  return { discarded, excluded, failed };
}
