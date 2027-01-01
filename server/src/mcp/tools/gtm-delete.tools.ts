/**
 * Herramientas gtm_* de eliminación de entidades y de adopción de entidades creadas a mano.
 */
import type { tagmanager_v2 } from 'googleapis';
import { assertUnused, dependentsOf, readWorkspaceContent, usedByText } from '../../audit/impact.js';
import { readLiveVersion } from '../../catalog/published.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../../gtm/client.js';
import { discardPendingItemsForEntity } from '../../gtm/pending-items.js';
import {
  assertManaged,
  deleteAgentEntity,
  ensureAgentFolder,
  recordAgentEntity,
  stripAgentPrefix,
} from '../../gtm/attribution.js';
import { resolveWorkspaceId } from '../../gtm/workspace-resolution.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { AppError } from '../../lib/errors.js';
import { withPropertyLocks } from '../../lib/process-lock.js';
import type { Operation } from '../../lib/operation.js';
import type { Question } from '../ask.js';
import { assertConnected, type FirstWrites } from '../tool.js';
import type { EntityType } from '../../gtm/types.js';
import { childLogger } from '../../lib/logger.js';

const log = childLogger('mcp.gtm.tools');

// --- Eliminación ---
// Ninguna llama a gtm_register_pending_item: un borrado nunca necesita QA de
// navegador — va directo a Aprobación (ver Cambio 1).

// `keepRecord`: sigue existiendo en otro workspace, así que el plugin lo sigue gestionando ahí.

export async function gtm_delete_tag(
  propertyAlias: string,
  workspaceId: string,
  tagId: string,
  keepRecord = false
): Promise<void> {
  assertManaged(propertyAlias, 'tag', tagId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  await assertUnused(property, workspaceId, 'tag', tagId);
  await client.deleteTag(property, workspaceId, tagId);
  if (!keepRecord) await deleteAgentEntity(propertyAlias, 'tag', tagId);
  // Un item pendiente apunta a este tag: si el tag ya no existe, el item no se
  // puede probar ni aprobar, así que se descarta con él (ver pending-items.ts).
  const discarded = await discardPendingItemsForEntity(propertyAlias, tagId, keepRecord ? workspaceId : undefined);
  if (discarded > 0) {
    log.info({ propertyAlias, tagId, discarded }, 'pending items descartados con el tag');
  }
}

/**
 * Eliminar un trigger es casi siempre "sacarlo de adentro del tag que lo
 * usa" (gtm_update_tag editando firingTriggerId) — la entidad de GTM recién
 * se borra si, después de eso, queda con 0 referencias. Si 1+ tags todavía
 * lo usan, falla cerrado sin borrar nada: el modelo tiene que sacar esa
 * referencia primero, en este u otro turno — nunca se hace limpieza en
 * cascada de forma automática.
 */
export async function gtm_delete_trigger(
  propertyAlias: string,
  workspaceId: string,
  triggerId: string,
  keepRecord = false
): Promise<void> {
  assertManaged(propertyAlias, 'trigger', triggerId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  await assertUnused(property, workspaceId, 'trigger', triggerId);
  await client.deleteTrigger(property, workspaceId, triggerId);
  if (!keepRecord) await deleteAgentEntity(propertyAlias, 'trigger', triggerId);
}

/**
 * Mismo patrón que gtm_delete_trigger, para variables: se borran recién
 * si ningún tag, trigger ni variable las lee.
 */
export async function gtm_delete_variable(
  propertyAlias: string,
  workspaceId: string,
  variableId: string,
  keepRecord = false
): Promise<void> {
  assertManaged(propertyAlias, 'variable', variableId);
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  await assertUnused(property, workspaceId, 'variable', variableId);
  await client.deleteVariable(property, workspaceId, variableId);
  if (!keepRecord) await deleteAgentEntity(propertyAlias, 'variable', variableId);
}

// --- Borrado de una lista ---

export interface ElementRef {
  propertyAlias: string;
  workspaceId: string;
  type: EntityType;
  id: string;
}

type Named = ElementRef & { name: string };
export type ElementProblem = Named & { reason: string };

export interface DeleteResult {
  deleted: Named[];
  excluded: ElementProblem[];
  failed: ElementProblem[];
}

const LABEL: Record<EntityType, string> = { tag: 'Tag', trigger: 'Trigger', variable: 'Variable' };
const ORDER: Record<EntityType, number> = { tag: 0, trigger: 1, variable: 2 };
const ID_KEY = { tag: 'tagId', trigger: 'triggerId', variable: 'variableId' } as const;
const DELETE = { tag: gtm_delete_tag, trigger: gtm_delete_trigger, variable: gtm_delete_variable };
const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'GTM no respondió como se esperaba.');

type Content = tagmanager_v2.Schema$ContainerVersion;
type Entity = { name?: string | null } & Record<string, unknown>;

const find = (content: Content, { type, id }: ElementRef) =>
  ((content[type] ?? []) as Entity[]).find((item) => item[ID_KEY[type]] === id);

/**
 * Qué se puede borrar y en qué orden. Simula los borrados uno a uno: algo de la lista
 * se borra cuando lo que dependía de ello, también de la lista, ya no está.
 */
function planDeletion(content: Content, elements: readonly ElementRef[]) {
  const excluded: ElementProblem[] = [];
  const order: Named[] = [];
  let pending: Named[] = [];
  for (const element of elements) {
    const entity = find(content, element);
    const named = { ...element, name: stripAgentPrefix(entity?.name ?? element.id) };
    try {
      if (!entity) throw new AppError('VALIDATION_ERROR', 'No existe en el workspace.');
      assertManaged(element.propertyAlias, element.type, element.id);
      pending.push(named);
    } catch (error) {
      excluded.push({ ...named, reason: reasonOf(error) });
    }
  }
  pending.sort((a, b) => ORDER[a.type] - ORDER[b.type]);
  let rest = content;
  for (let isProgress = true; isProgress;) {
    isProgress = false;
    for (const element of pending) {
      if (dependentsOf(rest, element).length > 0) continue;
      order.push(element);
      rest = {
        ...rest,
        [element.type]: ((rest[element.type] ?? []) as Entity[]).filter(
          (item) => item[ID_KEY[element.type]] !== element.id
        ),
      };
      pending = pending.filter((item) => item !== element);
      isProgress = true;
    }
  }
  for (const element of pending)
    excluded.push({ ...element, reason: `Todavía depende de esto ${usedByText(dependentsOf(rest, element))}.` });
  order.sort((a, b) => ORDER[a.type] - ORDER[b.type] || 0);
  return { order, excluded };
}

const elementKey = (item: ElementRef) => [item.propertyAlias, item.type, item.id].join('\u0000');

/** En qué otros workspaces están estos elementos. Un workspace que no se pudo leer cuenta como que sí. */
async function findElsewhere(
  property: GtmPropertyRecord,
  workspaces: readonly tagmanager_v2.Schema$Workspace[],
  elements: readonly ElementRef[]
): Promise<Map<string, Set<string>>> {
  const client = getGtmClient();
  const LIST = {
    tag: client.listTags.bind(client),
    trigger: client.listTriggers.bind(client),
    variable: client.listVariables.bind(client),
  };
  const found = new Map<string, Set<string>>();
  for (const { workspaceId } of workspaces) {
    if (!workspaceId) continue;
    for (const type of new Set(elements.map((item) => item.type))) {
      const wanted = elements.filter((item) => item.type === type);
      if (wanted.every((item) => item.workspaceId === workspaceId)) continue;
      const rows = (await LIST[type](property, workspaceId).catch(() => null)) as Entity[] | null;
      for (const item of wanted) {
        if (rows && !rows.some((row) => row[ID_KEY[type]] === item.id)) continue;
        found.set(elementKey(item), (found.get(elementKey(item)) ?? new Set()).add(workspaceId));
      }
    }
  }
  return found;
}

/** `undefined`: no se pudo leer. `null`: todavía no hay nada publicado. */
const published = async (alias: string) => readLiveVersion(alias).catch(() => undefined);

/** Borra una lista con un solo diálogo. Lo que no se puede borrar queda fuera y se muestra ahí. */
export async function deleteElements(
  elements: readonly ElementRef[],
  {
    ask,
    firstWrites,
    operation = {},
  }: {
    ask: (question: Question) => Promise<unknown>;
    firstWrites: (...aliases: string[]) => Promise<FirstWrites | null>;
    operation?: Operation;
  }
): Promise<DeleteResult> {
  const unique = [...new Map(elements.map((item) => [`${elementKey(item)}\u0000${item.workspaceId}`, item])).values()];
  // Una propiedad quitada o que no existe queda fuera; las demás siguen.
  const unavailable: ElementProblem[] = [];
  const aliases: string[] = [];
  for (const alias of new Set(unique.map((item) => item.propertyAlias))) {
    try {
      await assertConnected(alias);
      aliases.push(alias);
    } catch (error) {
      unavailable.push(
        ...unique
          .filter((item) => item.propertyAlias === alias)
          .map((item) => ({ ...item, name: item.id, reason: reasonOf(error) }))
      );
    }
  }
  return withPropertyLocks(
    aliases,
    async () => {
      const order: Named[] = [];
      const excluded: ElementProblem[] = [...unavailable];
      const blocks: string[] = [];
      const elsewhere = new Map<string, Set<string>>();
      for (const alias of aliases) {
        const own = unique.filter((item) => item.propertyAlias === alias);
        const mine: Named[] = [];
        let zonesUnread = false;
        let property: Awaited<ReturnType<typeof getProperty>>;
        try {
          property = await getProperty(alias);
          const byPlace = new Map<string, ElementRef>();
          for (const item of own) {
            const workspaceId = await resolveWorkspaceId(alias, item.workspaceId);
            byPlace.set(`${elementKey(item)}\u0000${workspaceId}`, { ...item, workspaceId });
          }
          const resolved = [...byPlace.values()];
          for (const workspaceId of new Set(resolved.map((item) => item.workspaceId))) {
            const content = await readWorkspaceContent(property, workspaceId);
            const plan = planDeletion(
              content,
              resolved.filter((item) => item.workspaceId === workspaceId)
            );
            mine.push(...plan.order);
            zonesUnread ||= content.zonesUnread && plan.order.some((item) => item.type !== 'tag');
            excluded.push(...plan.excluded);
          }
        } catch (error) {
          operation.signal?.throwIfAborted();
          excluded.push(...own.map((item) => ({ ...item, name: item.id, reason: reasonOf(error) })));
          continue;
        }
        if (mine.length === 0) continue;
        order.push(...mine);
        const workspaces = await getGtmClient().listWorkspaces(property);
        for (const [key, places] of await findElsewhere(property, workspaces, mine)) elsewhere.set(key, places);
        const nameOfWorkspace = (id: string) => workspaces.find((item) => item.workspaceId === id)?.name ?? id;
        const isSeveral = new Set(mine.map((item) => item.workspaceId)).size > 1;
        const live = await published(alias);
        const isLive = (item: Named) => {
          const found = live && find(live, item);
          return Boolean(found) && found!.paused !== true;
        };
        blocks.push(
          [
            `${dialogText(alias)} (${containerLabel(property)})`,
            ...mine.map(
              (item) =>
                `• ${LABEL[item.type]} «${dialogText(item.name, 80)}»${isSeveral ? ` en el workspace «${dialogText(nameOfWorkspace(item.workspaceId), 80)}»` : ''}${isLive(item) ? ' (publicado)' : ''}`
            ),
            ...(live === undefined ? ['No se pudo comprobar qué está publicado.'] : []),
            ...(zonesUnread
              ? ['No se pudo comprobar si alguna zona del contenedor usa estos triggers o variables.']
              : []),
          ].join('\n')
        );
      }
      const line = (item: ElementProblem) =>
        `• ${LABEL[item.type]} «${dialogText(item.name, 80)}»: ${dialogText(item.reason, 200)}`;
      if (order.length === 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          `No se borró nada. ${excluded.map((item) => `«${item.name}»: ${item.reason}`).join(' ')}`
        );
      }
      operation.signal?.throwIfAborted();
      // Si además es lo primero que el plugin cambia ahí, se confirma en el mismo diálogo.
      const permission = await firstWrites(...new Set(order.map((item) => item.propertyAlias)));
      await ask({
        message: [
          `¿Borrar ${order.length === 1 ? 'este elemento' : `estos ${order.length} elementos`}? Solo lo que ya estaba en una versión se puede recuperar después, mientras no crees otra.`,
          ...blocks,
          ...(excluded.length > 0 ? [['No se borran:', ...excluded.map(line)].join('\n')] : []),
          ...(permission ? [permission.text] : []),
          'El sitio no cambia hasta que publiques.',
        ].join('\n\n'),
        confirm: 'Sí, borrar',
      });
      permission?.save();
      const deleted: Named[] = [];
      const failed: ElementProblem[] = [];
      for (const [index, item] of order.entries()) {
        // Al cancelar a mitad se cuenta lo que ya se borró.
        if (operation.signal?.aborted) {
          failed.push(...order.slice(index).map((rest) => ({ ...rest, reason: 'Se canceló antes de borrarlo.' })));
          break;
        }
        operation.progress?.(index, order.length, 'Borrando');
        // Cada borrado vuelve a comprobar que nada lo use, también lo que no se pudo borrar antes.
        try {
          const places = elsewhere.get(elementKey(item));
          places?.delete(item.workspaceId);
          await DELETE[item.type](item.propertyAlias, item.workspaceId, item.id, Boolean(places?.size));
          deleted.push(item);
        } catch (error) {
          failed.push({ ...item, reason: reasonOf(error) });
        }
      }
      return { deleted, excluded, failed };
    },
    { signal: operation.signal }
  );
}

// --- Atribución ---

/** Pone bajo gestión una entidad que ya existía: la mueve a la carpeta del agente y la registra. No la modifica. */
export async function gtm_adopt_entity(
  propertyAlias: string,
  workspaceId: string,
  entityType: EntityType,
  entityId: string
): Promise<void> {
  const client = getGtmClient();
  const property = await getProperty(propertyAlias);
  // La lectura confirma que existe antes de registrarla.
  if (entityType === 'tag') {
    await client.getTag(property, workspaceId, entityId);
    await ensureAgentFolder(client, property, workspaceId, { tagId: [entityId] });
  } else if (entityType === 'trigger') {
    await client.getTrigger(property, workspaceId, entityId);
    await ensureAgentFolder(client, property, workspaceId, { triggerId: [entityId] });
  } else {
    await client.getVariable(property, workspaceId, entityId);
    await ensureAgentFolder(client, property, workspaceId, { variableId: [entityId] });
  }
  await recordAgentEntity(propertyAlias, entityType, entityId);
}
