/**
 * Catálogo de eventos. Se arma al consultarlo, desde las versiones publicadas en GTM y lo
 * aprobado que espera en el borrador: no hay una copia que pueda quedar desactualizada.
 */
import type { tagmanager_v2 } from 'googleapis';
import { stripAgentPrefix, listAgentManagedEntities } from '../gtm/attribution.js';
import { getGtmClient, getProperty, listProperties, type GtmPropertyRecord } from '../gtm/client.js';
import { mapGtmParameters, type CatalogParameter } from '../gtm/parameter-mapper.js';
import { getMostRecentApprovedPendingItemForEntity } from '../gtm/pending-items.js';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import { describeSdkAction } from '../gtm/sdk-action.js';
import {
  extractSdkEventName,
  extractTagEventName,
  isSdkInstallTag,
  readSdkEvent,
  readSdkEvents,
} from '../gtm/tagging-style.js';
import { PLATFORM_CATALOG, type PlatformId } from '../gtm/platform-catalog/catalog.js';
import { platformOfTemplate } from '../gtm/platform-suggestions.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { propertyState, readState, type CatalogValidation, type PendingItem } from '../store/state.js';
import { localDay } from '../store/today.js';
import { references, testedFingerprint, type ContainerContent } from './config-fingerprint.js';
import { readDescriptions } from './descriptions.js';
import { syncPublished, type PublishedState } from './published.js';
import {
  EVENT_HEALTH_LABEL,
  EVENT_STATE_LABEL,
  toEventState,
  type EventHealth,
  type EventState,
  type FilterState,
} from './states.js';
import { isCorrectionOpen, resolveEventHealth } from './validation/status.js';

const log = childLogger('catalog.query');

/** Cuántas publicaciones anteriores se miran para encontrar eventos eliminados y fechar los cambios de estado. */
const LOOKBACK = 3;

export interface TriggerSummary {
  triggerName: string;
  triggerType: string | null;
  triggerConditionDetail: string | null;
}

/** Los que GTM trae de fábrica no figuran en la versión: solo se conocen por su ID. */
const BUILT_IN_TRIGGERS: Record<string, tagmanager_v2.Schema$Trigger> = {
  '2147479553': { name: 'All Pages', type: 'pageview' },
  '2147479572': { name: 'Consent Initialization - All Pages', type: 'consentInit' },
  '2147479573': { name: 'Initialization - All Pages', type: 'init' },
};

export interface CatalogRow {
  /** `propiedad:ID de tag`. */
  id: string;
  propertyAlias: string;
  tagId: string;
  eventName: string;
  tagName: string;
  tagType: string | null;
  /** A quién le llegan los datos, con el nombre que usa la persona. */
  platform: string;
  triggerName: string;
  triggerType: string | null;
  /** Condiciones del trigger en JSON; null si no tiene. */
  triggerConditionDetail: string | null;
  /** Los demás triggers que también lo activan. */
  otherTriggers?: TriggerSummary[];
  /** Cómo detecta la acción un evento del SDK; null si el tag no lo declara. */
  detection: string | null;
  parameters: CatalogParameter[];
  /** Parámetros con un valor escrito en el tag, sin variables: es el único que pueden tener. */
  fixed?: Record<string, string>;
  /** Estado del evento: con varios tags, el mismo en todos. */
  status: EventState;
  statusText: string;
  /** Desde cuándo tiene ese estado; null si no se sabe. */
  stateSince: string | null;
  /** El tag está en pausa en lo publicado. */
  paused: boolean;
  /** El tag está publicado y sin pausar: solo eso se prueba, se vigila y tiene salud. */
  isLive: boolean;
  health: EventHealth | null;
  healthText: string | null;
  /** Solo tiene sentido al monitorear: aquí siempre es false. */
  possibleFalseAlarm: boolean;
  correcting: boolean;
  validation: Pick<CatalogValidation, 'outcome' | 'reason' | 'validatedAt'> | null;
  /** Vacío si el tag todavía no se publicó. */
  containerVersionId: string;
  /** Cuándo vio el plugin esa versión publicada. GTM no informa la fecha de publicación. */
  publishedAt: string | null;
  managed: boolean;
  expectedInGa4: boolean;
  /** Prueba guardada con la que se puede volver a validar. */
  qaItemId: string | null;
  configFingerprint: string;
  /**
   * El tag envía además este evento (otro que registra, o el de un recorrido que vence). La prueba guardada y la
   * validación son del principal.
   */
  secondary?: boolean;
}

export interface CatalogFilters {
  propertyAlias?: string;
  status?: FilterState;
  sinceDate?: string;
  untilDate?: string;
  search?: string;
  missingDescription?: boolean;
}

const PLATFORM_OF_TYPE: Partial<Record<string, PlatformId>> = {
  gaawe: 'ga4',
  googtag: 'ga4',
  awct: 'google_ads',
  sp: 'google_ads',
  flc: 'floodlight',
  fls: 'floodlight',
  baut: 'bing',
};

export function platformLabel(
  tag: tagmanager_v2.Schema$Tag,
  templates: readonly tagmanager_v2.Schema$CustomTemplate[],
  usesSdk: boolean
): string {
  if (usesSdk) return 'SDK de Tracking';
  if (tag.type === 'html') return 'Código personalizado';
  const id = PLATFORM_OF_TYPE[tag.type ?? ''] ?? platformOfTemplate(tag.type ?? '', templates);
  return PLATFORM_CATALOG.find((spec) => spec.id === id)?.label ?? 'Otra';
}

function conditionsOf(trigger: tagmanager_v2.Schema$Trigger | undefined): string | null {
  const groups = (['customEventFilter', 'filter', 'autoEventFilter'] as const).filter(
    (key) => (trigger?.[key]?.length ?? 0) > 0
  );
  if (!trigger || groups.length === 0) return null;
  return JSON.stringify(
    groups.length === 1 ? trigger[groups[0]!] : Object.fromEntries(groups.map((key) => [key, trigger[key]]))
  );
}

function fixedValues(tag: tagmanager_v2.Schema$Tag): Record<string, string> {
  const variables = new Set(references(tag.parameter));
  return Object.fromEntries(
    mapGtmParameters(tag.parameter)
      .filter(
        ({ source, type }) =>
          source && type !== 'array' && type !== 'object' && !source.includes('{{') && !variables.has(source)
      )
      .map(({ name, source }) => [name, source])
  );
}

const OTHERWISE_DETECTION = 'Cuando un recorrido vence sin terminar';

/** Los eventos de un tag del SDK además del que le da nombre, con cómo detecta cada uno. */
function otherSdkEvents(tag: tagmanager_v2.Schema$Tag, first: string | null): Map<string, string | null> {
  const found = new Map<string, string | null>();
  for (const { name, config } of readSdkEvents(tag)) {
    if (!found.has(name)) found.set(name, config ? describeSdkAction(config).detection : null);
    const otherwise = (config?.otherwise as { name?: unknown } | undefined)?.name;
    if (typeof otherwise === 'string' && !found.has(otherwise)) found.set(otherwise, OTHERWISE_DETECTION);
  }
  if (first !== null) found.delete(first);
  return found;
}

/** Lo que dice una versión de cada tag que envía un evento. */
type TagEvent = Pick<
  CatalogRow,
  | 'id'
  | 'propertyAlias'
  | 'tagId'
  | 'eventName'
  | 'tagName'
  | 'tagType'
  | 'platform'
  | 'triggerName'
  | 'triggerType'
  | 'triggerConditionDetail'
  | 'otherTriggers'
  | 'detection'
  | 'parameters'
  | 'fixed'
  | 'containerVersionId'
  | 'paused'
  | 'managed'
  | 'expectedInGa4'
  | 'configFingerprint'
  | 'secondary'
>;

function summaryOf(trigger: tagmanager_v2.Schema$Trigger | undefined): TriggerSummary {
  return {
    triggerName: trigger?.name ? stripAgentPrefix(trigger.name) : 'sin trigger asociado',
    triggerType: trigger?.type ?? null,
    triggerConditionDetail: conditionsOf(trigger),
  };
}

export function eventsInVersion(
  propertyAlias: string,
  version: tagmanager_v2.Schema$ContainerVersion,
  managedTagIds: ReadonlySet<string>,
  options: { withPaused?: boolean } = {}
): TagEvent[] {
  const tags = (version.tag ?? []).filter(
    (tag) => tag.tagId && (options.withPaused || tag.paused !== true) && !isSdkInstallTag(tag)
  );
  const hasGa4Events = tags.some((tag) => tag.type === 'gaawe' && tag.paused !== true);
  return tags.flatMap((tag) => {
    const managed = managedTagIds.has(tag.tagId!);
    const tagName = stripAgentPrefix(tag.name ?? tag.tagId!);
    const sdkEvent = extractSdkEventName(tag);
    const known = extractTagEventName(tag) ?? sdkEvent;
    // Lo que no creó el plugin y no declara un evento es un tag base, no un evento.
    if (!known && !managed) return [];
    const [first, ...others] = (tag.firingTriggerId ?? []).flatMap(
      (id) => version.trigger?.find((item) => item.triggerId === id) ?? BUILT_IN_TRIGGERS[id] ?? []
    );
    const events: TagEvent[] = [
      {
        id: `${propertyAlias}:${tag.tagId}`,
        propertyAlias,
        tagId: tag.tagId!,
        eventName: known ?? tagName,
        tagName,
        tagType: tag.type ?? null,
        platform: platformLabel(tag, version.customTemplate ?? [], sdkEvent !== null),
        ...summaryOf(first),
        ...(others.length > 0 ? { otherTriggers: others.map(summaryOf) } : {}),
        detection: sdkEvent !== null ? describeSdkAction(readSdkEvent(tag)!.config).detection : null,
        parameters: mapGtmParameters(tag.parameter),
        fixed: fixedValues(tag),
        containerVersionId: version.containerVersionId ?? '',
        paused: tag.paused === true,
        managed,
        expectedInGa4: known !== null && (tag.type === 'gaawe' || (sdkEvent !== null && hasGa4Events)),
        configFingerprint: testedFingerprint(version, tag.tagId!)!,
      },
    ];
    const [main] = events;
    for (const [eventName, detection] of otherSdkEvents(tag, sdkEvent))
      if (eventName !== main!.eventName)
        events.push({ ...main!, id: `${main!.id}:${eventName}`, eventName, detection, secondary: true });
    return events;
  });
}

export interface PropertyCatalog {
  rows: CatalogRow[];
  published: PublishedState;
}

/** Una publicación anterior. `events` es null si esa versión ya no está en GTM. */
interface Snapshot {
  containerVersionId: string;
  detectedAt: string;
  version: tagmanager_v2.Schema$ContainerVersion | null;
  events: TagEvent[] | null;
}

async function readEarlier(property: GtmPropertyRecord, managed: ReadonlySet<string>): Promise<Snapshot[]> {
  const snapshots: Snapshot[] = [];
  for (const { containerVersionId, detectedAt } of propertyState(property.alias)
    .publications.slice(0, -1)
    .reverse()
    .slice(0, LOOKBACK)) {
    let version: tagmanager_v2.Schema$ContainerVersion | null = null;
    try {
      version = await getGtmClient().getVersion(property, containerVersionId);
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'GTM_NOT_FOUND')) throw error;
      log.info({ propertyAlias: property.alias, containerVersionId }, 'versión anterior borrada en GTM');
    }
    snapshots.push({
      containerVersionId,
      detectedAt,
      version,
      events: version && eventsInVersion(property.alias, version, managed, { withPaused: true }),
    });
  }
  return snapshots;
}

const publishedState = (events: readonly TagEvent[], eventName: string): EventState => {
  const own = events.filter((event) => event.eventName === eventName);
  if (own.length === 0) return 'deleted';
  return own.some((event) => !event.paused) ? 'active' : 'paused';
};

/** Cuándo vio el plugin el cambio al estado de hoy. Sin haber visto el anterior, no se sabe. `history` va de la más nueva a la más vieja. */
function sinceOf(history: ReadonlyArray<Pick<Snapshot, 'detectedAt' | 'events'>>, eventName: string): string | null {
  const [current, ...earlier] = history;
  if (!current?.events) return null;
  const state = publishedState(current.events, eventName);
  let since = current.detectedAt;
  for (const snapshot of earlier) {
    if (!snapshot.events) return null;
    if (publishedState(snapshot.events, eventName) !== state) return since;
    since = snapshot.detectedAt;
  }
  return null;
}

/**
 * Lo aprobado que sigue en el borrador y nunca se publicó. Una aprobación cuyo contenido ya
 * salió en una versión anterior no cuenta: volver atrás deja el workspace como estaba.
 */
async function approvedDrafts(
  property: GtmPropertyRecord,
  managed: ReadonlySet<string>,
  live: ContainerContent | null,
  earlier: () => Promise<Snapshot[]>
): Promise<Array<{ event: TagEvent; approvedAt: string | null }>> {
  const approved = new Map<string, PendingItem>();
  for (const item of readState().pendingItems) {
    if (
      item.propertyAlias !== property.alias ||
      item.entityType !== 'tag' ||
      item.qaStatus !== 'approved' ||
      item.rejectedAt
    )
      continue;
    const previous = approved.get(item.entityId);
    if (!previous || previous.requestedAt <= item.requestedAt) approved.set(item.entityId, item);
  }
  let candidates = [...approved.values()].filter(
    (item) =>
      item.approvedFingerprint !== null && item.approvedFingerprint !== (live && testedFingerprint(live, item.entityId))
  );
  if (candidates.length === 0) return [];
  const versions = (await earlier()).flatMap((snapshot) => (snapshot.version ? [snapshot.version] : []));
  candidates = candidates.filter(
    (item) => !versions.some((version) => testedFingerprint(version, item.entityId) === item.approvedFingerprint)
  );

  const drafts: Array<{ event: TagEvent; approvedAt: string | null }> = [];
  for (const workspaceId of new Set(candidates.map((item) => item.workspaceId))) {
    let content: ContainerContent;
    try {
      const { tags, triggers, variables, templates } = await readWorkspace(getGtmClient(), property, workspaceId);
      content = { tag: tags, trigger: triggers, variable: variables, customTemplate: templates };
    } catch (error) {
      if (error instanceof AppError && error.code === 'GTM_NOT_FOUND') continue;
      throw error;
    }
    const events = eventsInVersion(property.alias, content, managed, { withPaused: true });
    for (const item of candidates.filter((candidate) => candidate.workspaceId === workspaceId)) {
      const event = events.find((found) => found.tagId === item.entityId);
      if (event && testedFingerprint(content, item.entityId) === item.approvedFingerprint) {
        drafts.push({ event: { ...event, containerVersionId: '' }, approvedAt: item.reviewedAt });
      }
    }
  }
  return drafts;
}

/**
 * Lo publicado, con lo pausado. Con `full` suma lo eliminado, lo aprobado que todavía no se
 * publicó y la fecha de cada estado: es lo que se muestra, no lo que se prueba o se vigila.
 */
export async function readPropertyCatalog(
  property: GtmPropertyRecord,
  options: { full?: boolean } = {}
): Promise<PropertyCatalog> {
  const { alias } = property;
  const published = await syncPublished(alias);
  const [managedTags, knowledge] = await Promise.all([listAgentManagedEntities(alias, 'tag'), listVocabulary()]);
  const managed = new Set(managedTags.map((tag) => tag.gtmEntityId));
  const described = readDescriptions(property.client, alias);
  const general = new Map(knowledge.parameters.map((parameter) => [parameter.name, parameter.description]));
  const { validations, corrections } = propertyState(alias);

  let cached: Promise<Snapshot[]> | null = null;
  const earlier = () => (cached ??= readEarlier(property, managed));
  const live = published.live ? eventsInVersion(alias, published.live, managed, { withPaused: true }) : [];
  const drafts = await approvedDrafts(property, managed, published.live, earlier);
  const history =
    options.full && published.current
      ? [{ detectedAt: published.current.detectedAt, events: live }, ...(await earlier())]
      : [];

  const liveNames = new Map(live.filter((event) => !event.secondary).map((event) => [event.tagId, event.eventName]));
  // Un cambio aprobado marca el evento publicado que toca; uno nuevo, el de su nombre.
  const pendingSince = new Map<string, string | null>();
  for (const { event, approvedAt } of drafts) {
    const name = liveNames.get(event.tagId) ?? event.eventName;
    const known = pendingSince.get(name);
    pendingSince.set(name, known && (!approvedAt || known < approvedAt) ? known : approvedAt);
  }

  const complete = async (
    event: TagEvent,
    status: EventState,
    stateSince: string | null,
    publishedAt: string | null,
    isLive: boolean
  ): Promise<CatalogRow> => {
    const approved = await getMostRecentApprovedPendingItemForEntity(alias, event.tagId);
    const item = event.secondary ? null : approved;
    const parameters = event.parameters.map((parameter) => {
      const description =
        described.get(`${event.eventName}\n${parameter.name}`) ??
        item?.parameterDescriptions?.[parameter.name] ??
        general.get(parameter.name);
      return description ? { ...parameter, description } : parameter;
    });
    const validation = isLive && !event.secondary ? validations[event.tagId] : undefined;
    const health = isLive
      ? resolveEventHealth({ configFingerprint: event.configFingerprint, validation }).health
      : null;
    return {
      ...event,
      parameters,
      status,
      statusText: EVENT_STATE_LABEL[status],
      stateSince,
      publishedAt,
      isLive,
      health,
      healthText: health && EVENT_HEALTH_LABEL[health],
      possibleFalseAlarm: false,
      correcting:
        isLive &&
        isCorrectionOpen({
          configFingerprint: event.configFingerprint,
          validation,
          correction: event.secondary ? undefined : corrections[event.tagId],
        }),
      validation: validation
        ? { outcome: validation.outcome, reason: validation.reason, validatedAt: validation.validatedAt }
        : null,
      qaItemId: item?.id ?? null,
    };
  };

  const rows = await Promise.all(
    live.map((event) => {
      const pending = pendingSince.has(event.eventName);
      const status = pending ? 'pending' : publishedState(live, event.eventName);
      const since = pending ? pendingSince.get(event.eventName)! : sinceOf(history, event.eventName);
      return complete(event, status, since, published.current?.detectedAt ?? null, !event.paused);
    })
  );
  if (!options.full) return { rows, published };

  const shown = new Set(live.map((event) => event.eventName));
  // Lo nuevo sin publicar. Un cambio de un tag publicado ya se ve en su fila.
  for (const { event } of drafts) {
    if (liveNames.has(event.tagId) || shown.has(event.eventName)) continue;
    rows.push(await complete(event, 'pending', pendingSince.get(event.eventName) ?? null, null, false));
  }
  for (const { event } of drafts) shown.add(liveNames.get(event.tagId) ?? event.eventName);

  const ids = new Set(rows.map((row) => row.id));
  for (const snapshot of await earlier()) {
    const gone = (snapshot.events ?? []).filter((event) => !shown.has(event.eventName));
    for (const event of gone) {
      // Al renombrar, el mismo tag queda en dos filas.
      const id = ids.has(event.id) && !event.secondary ? `${event.id}:${event.eventName}` : event.id;
      ids.add(id);
      rows.push(
        await complete({ ...event, id }, 'deleted', sinceOf(history, event.eventName), snapshot.detectedAt, false)
      );
    }
    for (const event of gone) shown.add(event.eventName);
  }
  return { rows, published };
}

export async function queryFilteredCatalog(filters: CatalogFilters): Promise<CatalogRow[]> {
  const properties = filters.propertyAlias ? [await getProperty(filters.propertyAlias)] : await listProperties();
  const rows: CatalogRow[] = [];
  for (const property of properties) rows.push(...(await readPropertyCatalog(property, { full: true })).rows);
  const search = filters.search?.toLowerCase();
  const status = filters.status && toEventState(filters.status);
  return rows.filter(
    (row) =>
      (!status || row.status === status) &&
      (!search || row.eventName.toLowerCase().includes(search)) &&
      (!filters.sinceDate || (row.publishedAt !== null && localDay(row.publishedAt) >= filters.sinceDate)) &&
      (!filters.untilDate || (row.publishedAt !== null && localDay(row.publishedAt) <= filters.untilDate)) &&
      (!filters.missingDescription || row.parameters.some((parameter) => !parameter.description))
  );
}
