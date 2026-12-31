/**
 * Lo que pasa solo al aprobar una prueba y después de publicar: se completa cada requerimiento y se
 * deja al día el catálogo. Un fallo aquí se avisa: nunca deshace la aprobación ni la publicación.
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { tagmanager_v2 } from 'googleapis';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import {
  eventConfigFingerprint,
  groupedTriggerIds,
  references,
  testedFingerprint,
  type ContainerContent,
} from '../catalog/config-fingerprint.js';
import { saveCatalog } from '../catalog/export.js';
import { dataNames, isGeneric, nameOf, valuesOf } from '../catalog/note.js';
import { readLiveVersion } from '../catalog/published.js';
import { eventsInVersion } from '../catalog/query.js';
import { cleanRoute, endpointOf, isPersonalName, momentOf, responseOf } from '../catalog/wording.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../gtm/client.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { cleanForReport } from '../lib/redact.js';
import { inertText } from '../store/markdown.js';
import { updateNote } from '../store/notes.js';
import { listPropertyNotes } from '../store/properties.js';
import { localDay } from '../store/today.js';
import { readState, updateState, type PendingItem } from '../store/state.js';
import {
  eventHeadings,
  headingOf,
  imageStem,
  PUBLISHED,
  readEvent,
  readRequest,
  readRequirement,
  writeEvent,
  writeRequest,
  type EventSection,
  type RequirementStatus,
} from './note.js';

const log = childLogger('requirements');
const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export interface RequirementUpdate {
  /** Catálogos que se dejaron al día. */
  catalog: string[];
  requirements: string[];
  warnings: string[];
}

const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** Las propiedades de un cliente. El ID de un pedido se repite entre clientes: sin esto se mezclan. */
export const aliasesOf = (client: string): ReadonlySet<string> =>
  new Set(listPropertyNotes().flatMap((note) => (note.client === client ? [note.alias] : [])));

/** El último pendiente de cada entidad que sigue en pie dentro de un requerimiento, en esas propiedades. */
export function itemsOf(requirementId: string, aliases: ReadonlySet<string>): PendingItem[] {
  const latest = new Map<string, PendingItem>();
  for (const item of readState().pendingItems) {
    if (item.requirementId !== requirementId || !aliases.has(item.propertyAlias)) continue;
    latest.set(`${item.propertyAlias}:${item.entityType}:${item.entityId}`, item);
  }
  return [...latest.values()].filter((item) => !item.rejectedAt);
}

async function readContent(property: GtmPropertyRecord, workspaceId: string): Promise<ContainerContent> {
  const { tags, triggers, variables, templates } = await readWorkspace(getGtmClient(), property, workspaceId);
  return { tag: tags, trigger: triggers, variable: variables, customTemplate: templates };
}

const variableConfig = (variable: tagmanager_v2.Schema$Variable) =>
  JSON.stringify([variable.type, variable.parameter, variable.formatValue]);

/** Qué creó y qué cambió un tag, con sus triggers y variables, frente a lo publicado. */
function changesOf(content: ContainerContent, live: ContainerContent | null, tagId: string): string[] {
  const tag = content.tag?.find((item) => item.tagId === tagId);
  if (!tag) return [];
  const changes: string[] = [];
  const note = (kind: string, name: string | null | undefined, before: string | undefined, now: string) => {
    if (before !== now)
      changes.push(
        `${before === undefined ? 'creó' : 'cambió'} ${kind} ${inertText(cleanForReport(stripAgentPrefix(name ?? '')))}`
      );
  };
  const before = live?.tag?.find((item) => item.tagId === tagId);
  note('tag', tag.name, before && eventConfigFingerprint(before, undefined), eventConfigFingerprint(tag, undefined));
  const used: unknown[] = [tag];
  const ids = [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])];
  for (const id of ids) {
    const trigger = content.trigger?.find((item) => item.triggerId === id);
    if (!trigger) continue;
    used.push(trigger);
    ids.push(...groupedTriggerIds(trigger).filter((member) => !ids.includes(member)));
    const published = live?.trigger?.find((item) => item.triggerId === id);
    note(
      'trigger',
      trigger.name,
      published && eventConfigFingerprint({}, published),
      eventConfigFingerprint({}, trigger)
    );
  }
  const queue = references(used);
  const seen = new Set<string>();
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    const variable = content.variable?.find((item) => item.name === name);
    if (!variable || seen.has(name)) continue;
    seen.add(name);
    const published = live?.variable?.find((item) => item.name === name);
    note('variable', variable.name, published && variableConfig(published), variableConfig(variable));
    queue.push(...references(variable.parameter));
  }
  return changes;
}

interface Draft {
  section: EventSection;
  /** Capturas por copiar: de dónde y con qué nombre. */
  images: Array<{ from: string; to: string }>;
  routes: string[];
}

/** Una sección por evento, con todos sus tags. */
function draftsOf(propertyAlias: string, content: ContainerContent, items: readonly PendingItem[]): Draft[] {
  const tags = items.filter((item) => item.entityType === 'tag' && item.qaStatus === 'approved');
  const events = eventsInVersion(propertyAlias, content, new Set(tags.map((item) => item.entityId)), {
    withPaused: true,
  });
  const byName = new Map<string, Array<{ event: (typeof events)[number]; item: PendingItem }>>();
  for (const item of tags) {
    // Lo que ya no es lo que se aprobó no se escribe como probado.
    if (testedFingerprint(content, item.entityId) !== item.approvedFingerprint) continue;
    const event = events.find((found) => found.tagId === item.entityId);
    if (!event) continue;
    // Un tag que envía cualquier evento no dice cuál: el que se probó sí.
    const generic = event.eventName === event.tagName || event.eventName.includes('{{');
    const name = (generic && item.qaSpec?.expectedEvent) || event.eventName;
    byName.set(name, [...(byName.get(name) ?? []), { event, item }]);
  }

  return [...byName].map(([eventName, found]) => {
    const parameters = new Map<string, string>();
    for (const { event, item } of found) {
      const data = dataNames(event, [item]);
      const values = valuesOf(event, data, [item]);
      for (const name of isGeneric(data) ? values.keys() : data.map(nameOf))
        parameters.set(name, values.get(name)?.text ?? '');
    }
    const evidence = found.flatMap(({ item }) =>
      (item.evidence ?? []).filter((entry) => entry.fingerprint === item.approvedFingerprint)
    );
    const passed = evidence.filter((entry) => entry.status === 'passed');
    const rules = found.flatMap(({ item }) => item.qaSpec?.simulate ?? []);
    const images = new Map<string, string>();
    let withheld = false;
    for (const { screenshot, viewport } of passed) {
      const extension = screenshot ? extname(screenshot.path).toLowerCase() : '';
      if (!screenshot || !IMAGES.has(extension) || !existsSync(screenshot.path)) continue;
      // Una página completa puede traer datos de la persona: no va a la carpeta compartida.
      if (screenshot.of === 'page') {
        withheld = true;
        continue;
      }
      images.set(
        `${imageStem(propertyAlias, eventName)}${viewport === 'mobile' ? '_movil' : ''}${extension}`,
        screenshot.path
      );
    }
    const isSensitive =
      images.size > 0 &&
      (found.some(({ item }) => item.qaSpec?.interactions.some((step) => step.type === 'fill')) ||
        [...parameters.keys()].some(isPersonalName));
    const testedAt = passed.at(-1)?.at ?? found[0]!.item.reviewedAt;
    return {
      section: {
        propertyAlias,
        event: cleanForReport(eventName),
        moment: unique(
          found.flatMap(({ event, item }) => [
            momentOf(event),
            ...(item.qaSpec?.simulate ?? []).map((rule) => `Respuesta: ${responseOf(rule)}`),
          ])
        ).map(cleanForReport),
        endpoint: unique(rules.map(endpointOf)),
        platform: unique(found.map(({ event }) => event.platform)),
        date: testedAt ? localDay(testedAt) : '',
        // Aprobado sin captura posible: la persona respondió por una prueba bloqueada.
        status: found.some(({ item }) => item.manualApprovedAt) ? 'Aprobado sin probar' : 'Probado',
        changes: [],
        previousVersion: '',
        publishedVersion: '',
        parameters: [...parameters],
        images: [...images.keys()].map((name) => `img/${name}`),
        isSensitive,
        withheld,
      },
      images: [...images].map(([name, from]) => ({ from, to: name })),
      routes: unique(passed.map((entry) => cleanRoute(entry.route))),
    };
  });
}

function copyImages(folder: string, draft: Draft): void {
  if (draft.images.length === 0) return;
  mkdirSync(join(folder, 'img'), { recursive: true });
  for (const { from, to } of draft.images) copyFileSync(from, join(folder, 'img', to));
}

/** El estado del pedido, por lo que dicen sus secciones y lo que este equipo aún tiene sin probar. */
function statusOf(text: string, client: string, requirementId: string): RequirementStatus {
  const sections = eventHeadings(text).map((heading) => readEvent(text, heading)!);
  const waiting = itemsOf(requirementId, aliasesOf(client)).filter(
    (item) => item.entityType === 'tag' && item.qaStatus !== 'approved'
  );
  const published = sections.filter((section) => section.status === PUBLISHED).length;
  if (published > 0) return published === sections.length && waiting.length === 0 ? 'Publicado' : 'Publicado en parte';
  if (waiting.length > 0) return 'En pruebas';
  return sections.length > 0 ? 'Probado' : 'Abierto';
}

interface Write {
  client: string;
  requirementId: string;
  drafts: Draft[];
  /** Ajusta cada sección con lo que ya decía la nota. */
  complete: (next: EventSection, previous: EventSection | null) => EventSection | null;
}

/** Escribe las secciones de un requerimiento. Lo publicado no se toca. */
function writeRequirement({ client, requirementId, drafts, complete }: Write, result: RequirementUpdate): void {
  const found = readRequirement(client, requirementId);
  if (!found) {
    result.warnings.push(`No se encuentra el requerimiento "${requirementId}" en la carpeta de notas.`);
    return;
  }
  if (readRequest(found.text).status === PUBLISHED) return;
  const written: Array<{ draft: Draft; section: EventSection }> = [];
  for (const draft of drafts) {
    const previous = readEvent(found.text, headingOf(draft.section.propertyAlias, draft.section.event));
    if (previous?.status === PUBLISHED) continue;
    const section = complete(draft.section, previous);
    if (!section) continue;
    copyImages(found.folder, draft);
    written.push({ draft, section });
    if (section.withheld)
      result.warnings.push(
        `La captura de página completa de «${section.event}» no se copió: puede mostrar datos personales.`
      );
    if (section.isSensitive)
      result.warnings.push(
        `La captura de «${section.event}» puede mostrar datos personales: revísala antes de compartir.`
      );
  }
  if (written.length === 0) return;
  const keyOf = ({ propertyAlias, event }: EventSection) =>
    [client, requirementId, headingOf(propertyAlias, event)].join('/');
  const { notedParameters } = readState();
  updateNote(found.file, found.text, (text) => {
    const next = written.reduce(
      (current, { section }) => writeEvent(current, section, notedParameters[keyOf(section)]),
      text
    );
    const request = readRequest(next);
    return writeRequest(next, {
      ...request,
      routes: unique([...request.routes, ...written.flatMap(({ draft }) => draft.routes)]),
      status: statusOf(next, client, requirementId),
    });
  });
  updateState((state) => {
    for (const { draft } of written)
      state.notedParameters[keyOf(draft.section)] = draft.section.parameters.map(([name]) => inertText(name));
  });
  result.requirements.push(requirementId);
}

async function attempt(result: RequirementUpdate, what: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    log.warn({ error }, what);
    result.warnings.push(
      `${what}: ${error instanceof AppError ? error.message : 'error al guardar en la carpeta de notas.'}`
    );
  }
}

async function updateCatalog(propertyAlias: string, result: RequirementUpdate): Promise<void> {
  await attempt(result, 'No se pudo actualizar el catálogo', async () => {
    const saved = await saveCatalog(propertyAlias);
    result.catalog = unique([...result.catalog, ...saved.files]);
    result.warnings.push(
      ...saved.notUpdated.map((item) => `El catálogo de "${item.propertyAlias}" no se actualizó: ${item.reason}`)
    );
  });
}

/** Llamar con los pendientes que quedaron aprobados, por la prueba o por la persona. */
export async function onQaApproved(itemIds: readonly string[]): Promise<RequirementUpdate> {
  const result: RequirementUpdate = { catalog: [], requirements: [], warnings: [] };
  const approved = readState().pendingItems.filter(
    (item) => itemIds.includes(item.id) && item.qaStatus === 'approved' && !item.rejectedAt
  );

  const clients = new Map<string, string>();
  for (const alias of unique(approved.map((item) => item.propertyAlias))) {
    await attempt(result, `No se pudo leer "${alias}"`, async () => {
      clients.set(alias, (await getProperty(alias)).client);
    });
  }
  // Un cliente tiene un solo catálogo y se escribe completo.
  for (const alias of new Map([...clients].map(([alias, client]) => [client, alias])).values())
    await updateCatalog(alias, result);

  for (const requirementId of unique(approved.flatMap((item) => item.requirementId ?? []))) {
    for (const alias of unique(
      approved.filter((item) => item.requirementId === requirementId).map((item) => item.propertyAlias)
    )) {
      const client = clients.get(alias);
      if (!client) continue;
      await attempt(result, `No se pudo completar el requerimiento "${requirementId}"`, async () => {
        const property = await getProperty(alias);
        const live = await readLiveVersion(alias);
        const items = itemsOf(requirementId, new Set([alias]));
        const workspaces = unique(items.map((item) => item.workspaceId));
        for (const workspaceId of workspaces) {
          let content: ContainerContent;
          try {
            content = await readContent(property, workspaceId);
          } catch (error) {
            // Un workspace que ya se publicó desaparece: lo suyo quedó escrito antes.
            if (error instanceof AppError && error.code === 'GTM_NOT_FOUND') continue;
            throw error;
          }
          const own = items.filter((item) => item.workspaceId === workspaceId);
          const drafts = draftsOf(alias, content, own);
          const changes = (event: string) => {
            const events = eventsInVersion(alias, content, new Set(own.map((item) => item.entityId)), {
              withPaused: true,
            });
            const tagIds = own
              .filter((item) =>
                events.some((found) => found.tagId === item.entityId && cleanForReport(found.eventName) === event)
              )
              .map((item) => item.entityId);
            return unique(tagIds.flatMap((tagId) => changesOf(content, live, tagId)));
          };
          writeRequirement(
            {
              client,
              requirementId,
              drafts,
              complete: (next, previous) => {
                const known = previous?.changes ?? [];
                const created = new Set(
                  known.filter((change) => change.startsWith('creó ')).map((change) => change.slice('creó '.length))
                );
                const found = changes(next.event).filter(
                  (change) => !(change.startsWith('cambió ') && created.has(change.slice('cambió '.length)))
                );
                return {
                  ...next,
                  changes: unique([...known, ...found]),
                  previousVersion: previous?.previousVersion || live?.containerVersionId || 'ninguna',
                };
              },
            },
            result
          );
        }
      });
    }
  }
  result.requirements = unique(result.requirements);
  result.warnings = unique(result.warnings);
  return result;
}

/** Llamar después de publicar, o de ver una publicación nueva, en una propiedad. */
export async function onPublished(propertyAlias: string): Promise<RequirementUpdate> {
  const result: RequirementUpdate = { catalog: [], requirements: [], warnings: [] };
  await updateCatalog(propertyAlias, result);
  await attempt(result, 'No se pudo completar los requerimientos', async () => {
    const own = readState().pendingItems.filter((item) => item.propertyAlias === propertyAlias && item.requirementId);
    if (own.length === 0) return;
    const { client } = await getProperty(propertyAlias);
    const live = await readLiveVersion(propertyAlias);
    if (!live) return;
    for (const requirementId of unique(own.map((item) => item.requirementId!))) {
      // Solo sale como publicado lo que la versión activa tiene tal como se aprobó.
      writeRequirement(
        {
          client,
          requirementId,
          drafts: draftsOf(propertyAlias, live, itemsOf(requirementId, new Set([propertyAlias]))),
          complete: (next, previous) => ({
            ...(previous ?? next),
            status: PUBLISHED,
            publishedVersion: live.containerVersionId!,
          }),
        },
        result
      );
    }
  });
  return result;
}
