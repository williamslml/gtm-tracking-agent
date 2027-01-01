/** gtm_discard_changes: deja tags, triggers y variables como en la última versión, con un solo diálogo. */
import type { tagmanager_v2 } from 'googleapis';
import { assertManaged, setPauseReason, stripAgentPrefix } from '../../gtm/attribution.js';
import { getGtmClient, getProperty } from '../../gtm/client.js';
import { discardPendingItemsForEntity } from '../../gtm/pending-items.js';
import type { EntityType } from '../../gtm/types.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { AppError } from '../../lib/errors.js';
import type { Operation } from '../../lib/operation.js';
import type { Question } from '../ask.js';
import type { FirstWrites } from '../tool.js';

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

interface Planned extends Named {
  isDeleted: boolean;
  fingerprint: string | undefined;
}

type Entity = { name?: string | null; fingerprint?: string | null };

const LABEL: Record<EntityType, string> = { tag: 'Tag', trigger: 'Trigger', variable: 'Variable' };
/** Primero lo que otros usan: así, al recuperar un tag, su trigger y sus variables ya están. */
const ORDER: Record<EntityType, number> = { variable: 0, trigger: 1, tag: 2 };
const ID_KEY = { tag: 'tagId', trigger: 'triggerId', variable: 'variableId' } as const;
const TYPES = Object.keys(ID_KEY) as EntityType[];

const NEW_ELEMENT =
  'Es nuevo y nunca estuvo en una versión, así que no hay a qué volver. Si sobra, bórralo con gtm_delete_elements.';
const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'GTM no respondió como se esperaba.');
const keyOf = (type: EntityType, id: string) => `${type}:${id}`;

/** Lo que cambió en el workspace, según GTM. */
function changesOf(status: tagmanager_v2.Schema$GetWorkspaceStatusResponse) {
  const changes = new Map<string, { status: string; entity: Entity }>();
  for (const change of status.workspaceChange ?? []) {
    for (const type of TYPES) {
      const entity = change[type] as (Entity & Record<string, unknown>) | undefined;
      if (entity) changes.set(keyOf(type, String(entity[ID_KEY[type]])), { status: change.changeStatus ?? '', entity });
    }
  }
  return changes;
}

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
  const [status, tag, trigger, variable] = await Promise.all([
    client.getWorkspaceStatus(property, workspaceId),
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
  ]);
  const current = new Map<string, Entity>([
    ...tag.map((item) => [keyOf('tag', item.tagId ?? ''), item] as const),
    ...trigger.map((item) => [keyOf('trigger', item.triggerId ?? ''), item] as const),
    ...variable.map((item) => [keyOf('variable', item.variableId ?? ''), item] as const),
  ]);
  const changes = changesOf(status);

  const planned: Planned[] = [];
  const excluded: DiscardProblem[] = [];
  for (const { type, id } of new Map(elements.map((item) => [keyOf(item.type, item.id), item])).values()) {
    const key = keyOf(type, id);
    const change = changes.get(key);
    const entity = current.get(key);
    const named = { type, id, name: stripAgentPrefix(entity?.name ?? change?.entity.name ?? id) };
    if (change?.status === 'deleted') {
      planned.push({ ...named, isDeleted: true, fingerprint: change.entity.fingerprint ?? undefined });
    } else if (change?.status === 'updated') {
      try {
        assertManaged(propertyAlias, type, id);
        planned.push({ ...named, isDeleted: false, fingerprint: entity?.fingerprint ?? undefined });
      } catch (error) {
        excluded.push({ ...named, reason: reasonOf(error) });
      }
    } else if (change?.status === 'added') {
      excluded.push({ ...named, reason: NEW_ELEMENT });
    } else {
      excluded.push({
        ...named,
        reason: entity ? 'No tiene cambios pendientes en el workspace.' : 'No existe en el workspace.',
      });
    }
  }
  // Sin nada que descartar no hay qué confirmar.
  if (planned.length === 0) return { discarded: [], excluded, failed: [] };
  planned.sort((a, b) => Number(b.isDeleted) - Number(a.isDeleted) || ORDER[a.type] - ORDER[b.type]);

  const permission = await firstWrites(propertyAlias);
  operation.signal?.throwIfAborted();
  await ask({
    message: [
      `¿Descartar los cambios de ${planned.length === 1 ? 'este elemento' : `estos ${planned.length} elementos`}? Esos cambios se pierden.`,
      [
        `${dialogText(propertyAlias)} (${containerLabel(property)})`,
        ...planned.map(
          (item) =>
            `• ${LABEL[item.type]} «${dialogText(item.name, 80)}»: ${item.isDeleted ? 'estaba borrado y se recupera' : 'pierde lo editado'}`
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
      'Quedan como en la última versión del contenedor: la publicada, salvo que haya una preparada sin publicar. El sitio no cambia.',
    ].join('\n\n'),
  });
  operation.signal?.throwIfAborted();
  permission?.save();

  const discarded: Named[] = [];
  const failed: DiscardProblem[] = [];
  for (const [index, { isDeleted: _isDeleted, fingerprint, ...item }] of planned.entries()) {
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
      await client.revertEntity(property, workspaceId, item.type, item.id, fingerprint);
    } catch (error) {
      failed.push({ ...item, reason: reasonOf(error) });
      continue;
    }
    discarded.push(item);
    // Los pendientes son de tags, y GTM repite los números entre tipos.
    if (item.type === 'tag') {
      await discardPendingItemsForEntity(propertyAlias, item.id);
      await setPauseReason(propertyAlias, item.id, null);
    }
  }
  return { discarded, excluded, failed };
}
