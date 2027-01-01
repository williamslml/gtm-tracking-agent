/** Qué se afecta al borrar, pausar o editar algo: quién lo usa, directa o indirectamente, y qué eventos dependen de ello. */
import type { tagmanager_v2 } from 'googleapis';
import { groupedTriggerIds, referencesOf } from '../catalog/config-fingerprint.js';
import { readWatchlist } from '../ga4/watchlist.js';
import { isManagedEntity, stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../gtm/client.js';
import { listEventContracts } from '../gtm/contracts.js';
import { pushedEventsOf } from '../gtm/code-style.js';
import { extractSdkEventName, isSdkInstallTag } from '../gtm/tagging-style.js';
import type { EntityType } from '../gtm/types.js';
import { AppError } from '../lib/errors.js';
import { eventNamesOf, sdkEventNames, basesOf, eventOf } from './rules.js';

type Version = tagmanager_v2.Schema$ContainerVersion;
type Tag = tagmanager_v2.Schema$Tag;

export type Use =
  | 'lo activa'
  | 'es su excepción'
  | 'lo agrupa'
  | 'lee su valor'
  | 'va en secuencia'
  | 'necesita su tag base'
  | 'necesita el SDK'
  | 'escucha su evento'
  | 'decide cuándo carga';

export interface Dependent {
  type: EntityType | 'zone';
  id: string;
  name: string;
  use: Use;
}

export interface AffectedTag {
  id: string;
  name: string;
  eventName: string | null;
  paused: boolean;
  /** Si está publicado y activo. `null` si no hay nada publicado o no se pudo leer. */
  live: boolean | null;
}

export interface Impact {
  entity: { type: EntityType; id: string; name: string; managed: boolean; live: boolean | null };
  usedBy: Dependent[];
  affectedTags: AffectedTag[];
  watchedEvents: string[];
  otherProperties: Array<{ eventName: string; propertyAlias: string }>;
  canDelete: boolean;
  notReviewed: string[];
}

type Bases = ReturnType<typeof basesOf>;

interface Ref {
  type: EntityType;
  id: string;
}

const nameOf = (entity: { name?: string | null }, id: string) => stripAgentPrefix(entity.name ?? id);

const MATCHES: Record<string, (name: string, expected: string) => boolean> = {
  equals: (name, expected) => name === expected,
  contains: (name, expected) => expected !== '' && name.includes(expected),
  startsWith: (name, expected) => expected !== '' && name.startsWith(expected),
  endsWith: (name, expected) => expected !== '' && name.endsWith(expected),
  matchRegex: (name, expected) => {
    try {
      // Una expresión que acepta cualquier cosa no espera este evento.
      const pattern = new RegExp(expected);
      return pattern.test(name) && !pattern.test('');
    } catch {
      return false;
    }
  },
};

/** El nombre del evento de la capa de datos, en una condición. */
const DATALAYER_EVENT = /^\{\{\s*_?event\s*\}\}$/i;

/** Triggers que esperan ese evento por su nombre, y los grupos que los reúnen. `variable`: dónde se busca el nombre. */
function triggersListeningTo(version: Version, eventName: string, variable: RegExp): Set<string> {
  const listening = (version.trigger ?? []).filter((trigger) =>
    [...(trigger.customEventFilter ?? []), ...(trigger.filter ?? [])].some((condition) => {
      const value = (key: string) => condition.parameter?.find((item) => item.key === key)?.value ?? '';
      return (
        value('negate') !== 'true' &&
        variable.test(value('arg0')) &&
        MATCHES[condition.type ?? '']?.(eventName, value('arg1')) === true
      );
    })
  );
  const ids = new Set(listening.map((trigger) => trigger.triggerId ?? ''));
  for (const id of ids)
    for (const trigger of version.trigger ?? [])
      if (groupedTriggerIds(trigger).includes(id)) ids.add(trigger.triggerId ?? '');
  return ids;
}

/** Los eventos que crea un tag: los que registra en el SDK, con el que envía si vence, y los que empuja él mismo. */
const createdBy = (tag: Tag) => ({
  sdk: sdkEventNames(tag),
  dataLayer: pushedEventsOf(tag),
});

function dependentsOfTag(version: Version, tag: Tag, bases: Bases): Dependent[] {
  const found: Dependent[] = [];
  const add = (other: Tag, use: Use) =>
    found.push({ type: 'tag', id: other.tagId ?? '', name: nameOf(other, other.tagId ?? ''), use });
  const others = (version.tag ?? []).filter((other) => other.tagId !== tag.tagId);
  const active = others.filter((other) => other.paused !== true);
  for (const other of others) {
    if ([...(other.setupTag ?? []), ...(other.teardownTag ?? [])].some((item) => item.tagName === tag.name))
      add(other, 'va en secuencia');
  }
  // Un tag en pausa ya no sostiene a los demás.
  if (tag.paused === true) return found;
  if (isSdkInstallTag(tag)) {
    if (!active.some(isSdkInstallTag))
      for (const other of active) if (extractSdkEventName(other)) add(other, 'necesita el SDK');
    return found;
  }
  for (const other of bases.has(tag) ? active : []) {
    if (extractSdkEventName(other) || !eventOf(other)) continue;
    const needed = bases.for([other]).filter((base) => base.tagId !== other.tagId);
    // Con otro tag base para el mismo destino, el evento sigue saliendo.
    if (needed.length === 1 && needed[0]!.tagId === tag.tagId) add(other, 'necesita su tag base');
  }
  const created = createdBy(tag);
  if (created.sdk.length + created.dataLayer.length === 0) return found;
  const elsewhere = active.map(createdBy);
  const listening = new Set(
    (['sdk', 'dataLayer'] as const).flatMap((kind) =>
      created[kind]
        // Si otro tag activo crea el mismo, quien lo escucha sigue activándose.
        .filter((name) => !elsewhere.some((other) => other[kind].includes(name)))
        .flatMap((name) => [...triggersListeningTo(version, name, kind === 'sdk' ? /event/i : DATALAYER_EVENT)])
    )
  );
  for (const other of active)
    if (other.firingTriggerId?.some((id) => listening.has(id))) add(other, 'escucha su evento');
  return found;
}

/** Lo que usa directamente a esa entidad. */
export function dependentsOf(version: Version, { type, id }: Ref, bases?: Bases): Dependent[] {
  if (type === 'tag') {
    const tag = version.tag?.find((item) => item.tagId === id);
    return tag ? dependentsOfTag(version, tag, bases ?? basesOf(version)) : [];
  }
  const found: Dependent[] = [];
  if (type === 'trigger') {
    for (const tag of version.tag ?? []) {
      const add = (use: Use) =>
        found.push({ type: 'tag', id: tag.tagId ?? '', name: nameOf(tag, tag.tagId ?? ''), use });
      if (tag.firingTriggerId?.includes(id)) add('lo activa');
      if (tag.blockingTriggerId?.includes(id)) add('es su excepción');
    }
    for (const trigger of version.trigger ?? []) {
      if (groupedTriggerIds(trigger).includes(id))
        found.push({
          type: 'trigger',
          id: trigger.triggerId ?? '',
          name: nameOf(trigger, trigger.triggerId ?? ''),
          use: 'lo agrupa',
        });
    }
    for (const zone of version.zone ?? []) {
      if (zone.boundary?.customEvaluationTriggerId?.includes(id))
        found.push({
          type: 'zone',
          id: zone.zoneId ?? '',
          name: nameOf(zone, zone.zoneId ?? ''),
          use: 'decide cuándo carga',
        });
    }
    return found;
  }
  const name = version.variable?.find((item) => item.variableId === id)?.name;
  if (!name) return [];
  const reads = (value: Parameters<typeof referencesOf>[0]) =>
    referencesOf(value).some((used) => stripAgentPrefix(used.trim()) === stripAgentPrefix(name));
  const add = (kind: EntityType, entity: { name?: string | null }, entityId: string) =>
    found.push({ type: kind, id: entityId, name: nameOf(entity, entityId), use: 'lee su valor' });
  for (const tag of version.tag ?? []) if (reads(tag)) add('tag', tag, tag.tagId ?? '');
  for (const trigger of version.trigger ?? []) if (reads(trigger)) add('trigger', trigger, trigger.triggerId ?? '');
  for (const variable of version.variable ?? [])
    if (variable.variableId !== id && reads(variable)) add('variable', variable, variable.variableId ?? '');
  for (const zone of version.zone ?? [])
    if (reads(zone))
      found.push({
        type: 'zone',
        id: zone.zoneId ?? '',
        name: nameOf(zone, zone.zoneId ?? ''),
        use: 'decide cuándo carga',
      });
  return found;
}

/** Todos los tags alcanzados, siguiendo la cadena: una variable, el trigger que la lee, el tag que ese trigger activa. */
export function affectedTags(version: Version, start: Ref): Tag[] {
  const seen = new Set([`${start.type} ${start.id}`]);
  const queue: Ref[] = [start];
  const bases = basesOf(version);
  for (const ref of queue) {
    for (const { type, id } of dependentsOf(version, ref, bases)) {
      if (type === 'zone' || seen.has(`${type} ${id}`)) continue;
      seen.add(`${type} ${id}`);
      queue.push({ type, id });
    }
  }
  return (version.tag ?? []).filter((tag) => seen.has(`tag ${tag.tagId}`));
}

/** `zonesUnread`: no se pudo saber si una zona usa un trigger o una variable. Quien borre tiene que decirlo. */
export type WorkspaceContent = Version & { zonesUnread: boolean };

export async function readWorkspaceContent(
  property: GtmPropertyRecord,
  workspaceId: string
): Promise<WorkspaceContent> {
  const client = getGtmClient();
  let zonesUnread = false;
  const [tag, trigger, variable, customTemplate, live] = await Promise.all([
    client.listTags(property, workspaceId),
    client.listTriggers(property, workspaceId),
    client.listVariables(property, workspaceId),
    client.listTemplates(property, workspaceId),
    // Las zonas solo se leen de lo publicado. Sin nada publicado no hay zonas; otro fallo se avisa.
    client.getLiveVersion(property).catch((error: unknown) => {
      zonesUnread = !(error instanceof AppError && error.code === 'GTM_NOT_FOUND');
      return null;
    }),
  ]);
  return { tag, trigger, variable, customTemplate, zone: live?.zone, zonesUnread };
}

export async function checkImpact(
  propertyAlias: string,
  workspaceId: string,
  entityType: EntityType,
  entityId: string,
  deletingWith: ReadonlyArray<{ entityType: EntityType; entityId: string }> = []
): Promise<Impact> {
  const property = await getProperty(propertyAlias);
  let neverPublished = false;
  const [content, published] = await Promise.all([
    readWorkspaceContent(property, workspaceId),
    getGtmClient()
      .getLiveVersion(property)
      .catch((error: unknown) => {
        neverPublished = error instanceof AppError && error.code === 'GTM_NOT_FOUND';
        return null;
      }),
  ]);
  const entity = {
    tag: content.tag?.find((item) => item.tagId === entityId),
    trigger: content.trigger?.find((item) => item.triggerId === entityId),
    variable: content.variable?.find((item) => item.variableId === entityId),
  }[entityType];
  if (!entity)
    throw new AppError(
      'VALIDATION_ERROR',
      `No existe ese ${entityType} en el workspace. Búscalo de nuevo con gtm_find_entity_by_name.`
    );

  const isLive = (list: ReadonlyArray<Record<string, unknown>> | undefined, key: string, id: string) =>
    published === null ? null : (list ?? []).some((item) => item[key] === id && item.paused !== true);
  const liveOf = {
    tag: (id: string) => isLive(published?.tag as Record<string, unknown>[] | undefined, 'tagId', id),
    trigger: (id: string) => isLive(published?.trigger as Record<string, unknown>[] | undefined, 'triggerId', id),
    variable: (id: string) => isLive(published?.variable as Record<string, unknown>[] | undefined, 'variableId', id),
  };
  const usedBy = dependentsOf(content, { type: entityType, id: entityId });
  // Lo que se borra junto con él no lo frena.
  const isLeaving = (item: Dependent) =>
    deletingWith.some((other) => other.entityType === item.type && other.entityId === item.id);
  const affected = affectedTags(content, { type: entityType, id: entityId });
  const events = new Set(affected.flatMap(eventNamesOf));
  const contracts = (await listEventContracts(propertyAlias)).filter((item) => events.has(item.eventName));
  return {
    entity: {
      type: entityType,
      id: entityId,
      name: nameOf(entity, entityId),
      managed: isManagedEntity(propertyAlias, entityType, entityId),
      live: liveOf[entityType](entityId),
    },
    usedBy,
    affectedTags: affected.map((tag) => ({
      id: tag.tagId ?? '',
      name: nameOf(tag, tag.tagId ?? ''),
      eventName: eventOf(tag),
      paused: tag.paused === true,
      live: liveOf.tag(tag.tagId ?? ''),
    })),
    watchedEvents: readWatchlist(property)
      .map((item) => item.eventName)
      .filter((name) => events.has(name)),
    otherProperties: contracts.map((item) => ({
      eventName: item.eventName,
      propertyAlias: item.emitterProperty === propertyAlias ? item.receiverProperty : item.emitterProperty,
    })),
    canDelete: usedBy.every(isLeaving),
    notReviewed: [
      ...(neverPublished
        ? ['Lo publicado: este contenedor todavía no publicó ninguna versión.']
        : published === null || content.zonesUnread
          ? ['Lo publicado, con sus zonas: no se pudo leer.']
          : []),
      'Lo que el sitio, las audiencias o los informes de GA4 hagan con estos eventos.',
    ],
  };
}

export function usedByText(usedBy: readonly Dependent[]): string {
  const list = usedBy
    .slice(0, 10)
    .map(({ type, name, use }) => `${type} «${name}» (${use})`)
    .join(', ');
  return usedBy.length > 10 ? `${list} y ${usedBy.length - 10} más` : list;
}

/** Borrar nunca arrastra a otros: lo que todavía se usa no se borra. */
export async function assertUnused(
  property: GtmPropertyRecord,
  workspaceId: string,
  entityType: EntityType,
  entityId: string
): Promise<void> {
  const usedBy = dependentsOf(await readWorkspaceContent(property, workspaceId), { type: entityType, id: entityId });
  if (usedBy.length === 0) return;
  throw new AppError(
    'VALIDATION_ERROR',
    `No se borró nada: todavía depende de esto ${usedByText(usedBy)}. Explícaselo a la persona y resuelve antes esas dependencias.`
  );
}
