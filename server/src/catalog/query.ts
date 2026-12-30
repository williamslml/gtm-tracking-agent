/**
 * Catálogo de eventos publicados. Se arma al consultarlo, desde la versión publicada en
 * GTM: no hay una copia que pueda quedar desactualizada.
 */
import type { tagmanager_v2 } from 'googleapis';
import { stripAgentPrefix, listAgentManagedEntities } from '../gtm/attribution.js';
import { getGtmClient, getProperty, listProperties, type GtmPropertyRecord } from '../gtm/client.js';
import { mapGtmParameters, type CatalogParameter } from '../gtm/parameter-mapper.js';
import { getMostRecentApprovedPendingItemForEntity } from '../gtm/pending-items.js';
import { extractSdkEventName, extractTagEventName, isSdkInstallTag } from '../gtm/tagging-style.js';
import { PLATFORM_CATALOG, type PlatformId } from '../gtm/platform-catalog/catalog.js';
import { platformOfTemplate } from '../gtm/platform-suggestions.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { propertyState } from '../store/state.js';
import { testedFingerprint } from './config-fingerprint.js';
import { readDescriptions } from './descriptions.js';
import { syncPublished, type PublishedState } from './published.js';

const log = childLogger('catalog.query');

/** Cuántas publicaciones anteriores se miran para encontrar eventos retirados. */
const LOOKBACK = 3;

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
  parameters: CatalogParameter[];
  status: 'active' | 'removed';
  containerVersionId: string;
  /** Cuándo vio el plugin esa versión publicada. GTM no informa la fecha de publicación. */
  publishedAt: string | null;
  managed: boolean;
  expectedInGa4: boolean;
  /** Prueba guardada con la que se puede volver a validar. */
  qaItemId: string | null;
  configFingerprint: string;
}

export interface CatalogFilters {
  propertyAlias?: string;
  status?: 'active' | 'removed';
  sinceDate?: string;
  untilDate?: string;
  search?: string;
  missingDescription?: boolean;
}

const PLATFORM_OF_TYPE: Partial<Record<string, PlatformId>> = { gaawe: 'ga4', googtag: 'ga4', awct: 'google_ads', sp: 'google_ads', flc: 'floodlight', fls: 'floodlight', baut: 'bing' };

export function platformLabel(tag: tagmanager_v2.Schema$Tag, templates: readonly tagmanager_v2.Schema$CustomTemplate[], usesSdk: boolean): string {
  if (usesSdk) return 'SDK de Tracking';
  if (tag.type === 'html') return 'Código personalizado';
  const id = PLATFORM_OF_TYPE[tag.type ?? ''] ?? platformOfTemplate(tag.type ?? '', templates);
  return PLATFORM_CATALOG.find((spec) => spec.id === id)?.label ?? 'Otra';
}

function conditionsOf(trigger: tagmanager_v2.Schema$Trigger | undefined): string | null {
  const groups = (['customEventFilter', 'filter', 'autoEventFilter'] as const).filter((key) => (trigger?.[key]?.length ?? 0) > 0);
  if (!trigger || groups.length === 0) return null;
  return JSON.stringify(groups.length === 1 ? trigger[groups[0]!] : Object.fromEntries(groups.map((key) => [key, trigger[key]])));
}

export function eventsInVersion(
  propertyAlias: string,
  version: tagmanager_v2.Schema$ContainerVersion,
  managedTagIds: ReadonlySet<string>
): Array<Omit<CatalogRow, 'status' | 'publishedAt' | 'qaItemId'>> {
  const tags = (version.tag ?? []).filter((tag) => tag.tagId && tag.paused !== true && !isSdkInstallTag(tag));
  const hasGa4Events = tags.some((tag) => tag.type === 'gaawe');
  return tags.flatMap((tag) => {
    const managed = managedTagIds.has(tag.tagId!);
    const tagName = stripAgentPrefix(tag.name ?? tag.tagId!);
    const sdkEvent = extractSdkEventName(tag);
    const known = extractTagEventName(tag) ?? sdkEvent;
    // Lo que no creó el plugin y no declara un evento es un tag base, no un evento.
    if (!known && !managed) return [];
    const trigger = version.trigger?.find((item) => item.triggerId === tag.firingTriggerId?.[0]);
    return [
      {
        id: `${propertyAlias}:${tag.tagId}`,
        propertyAlias,
        tagId: tag.tagId!,
        eventName: known ?? tagName,
        tagName,
        tagType: tag.type ?? null,
        platform: platformLabel(tag, version.customTemplate ?? [], sdkEvent !== null),
        triggerName: trigger?.name ? stripAgentPrefix(trigger.name) : 'sin trigger asociado',
        triggerType: trigger?.type ?? null,
        triggerConditionDetail: conditionsOf(trigger),
        parameters: mapGtmParameters(tag.parameter),
        containerVersionId: version.containerVersionId ?? '',
        managed,
        expectedInGa4: known !== null && (tag.type === 'gaawe' || (sdkEvent !== null && hasGa4Events)),
        configFingerprint: testedFingerprint(version, tag.tagId!)!,
      },
    ];
  });
}

export interface PropertyCatalog {
  rows: CatalogRow[];
  published: PublishedState;
}

export async function readPropertyCatalog(property: GtmPropertyRecord, options: { withRemoved?: boolean } = {}): Promise<PropertyCatalog> {
  const { alias } = property;
  const published = await syncPublished(alias);
  const [managedTags, knowledge] = await Promise.all([listAgentManagedEntities(alias, 'tag'), listVocabulary()]);
  const managed = new Set(managedTags.map((tag) => tag.gtmEntityId));
  const described = readDescriptions(property.client, alias);
  const general = new Map(knowledge.parameters.map((parameter) => [parameter.name, parameter.description]));

  const complete = async (event: ReturnType<typeof eventsInVersion>[number], status: CatalogRow['status'], publishedAt: string | null) => {
    const item = await getMostRecentApprovedPendingItemForEntity(alias, event.tagId);
    const parameters = event.parameters.map((parameter) => {
      const description =
        described.get(`${event.eventName}\n${parameter.name}`) ?? item?.parameterDescriptions?.[parameter.name] ?? general.get(parameter.name);
      return description ? { ...parameter, description } : parameter;
    });
    return { ...event, parameters, status, publishedAt, qaItemId: item?.id ?? null };
  };

  const rows = published.live
    ? await Promise.all(eventsInVersion(alias, published.live, managed).map((event) => complete(event, 'active', published.current?.detectedAt ?? null)))
    : [];
  if (options.withRemoved) {
    const present = new Set(rows.map((row) => row.tagId));
    const earlier = propertyState(alias).publications.slice(0, -1).reverse().slice(0, LOOKBACK);
    for (const publication of earlier) {
      try {
        const version = await getGtmClient().getVersion(property, publication.containerVersionId);
        for (const event of eventsInVersion(alias, version, managed)) {
          if (present.has(event.tagId)) continue;
          present.add(event.tagId);
          rows.push(await complete(event, 'removed', publication.detectedAt));
        }
      } catch (error) {
        if (!(error instanceof AppError && error.code === 'GTM_NOT_FOUND')) throw error;
        log.info({ propertyAlias: alias, containerVersionId: publication.containerVersionId }, 'versión anterior borrada en GTM');
      }
    }
  }
  return { rows, published };
}

export async function queryFilteredCatalog(filters: CatalogFilters): Promise<CatalogRow[]> {
  const properties = filters.propertyAlias ? [await getProperty(filters.propertyAlias)] : await listProperties();
  const rows: CatalogRow[] = [];
  for (const property of properties) {
    rows.push(...(await readPropertyCatalog(property, { withRemoved: filters.status !== 'active' })).rows);
  }
  const search = filters.search?.toLowerCase();
  return rows.filter(
    (row) =>
      (!filters.status || row.status === filters.status) &&
      (!search || row.eventName.toLowerCase().includes(search)) &&
      (!filters.sinceDate || (row.publishedAt !== null && row.publishedAt.slice(0, 10) >= filters.sinceDate)) &&
      (!filters.untilDate || (row.publishedAt !== null && row.publishedAt.slice(0, 10) <= filters.untilDate)) &&
      (!filters.missingDescription || row.parameters.some((parameter) => !parameter.description))
  );
}
