/** Catálogo completo de eventos y exportaciones con filtro. En la carpeta de notas todo es `.md`. */
import type { tagmanager_v2 } from 'googleapis';
import { readWorkspace } from '../approval/workspace-snapshot.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { getGtmClient, getProperty, listProperties, type GtmPropertyRecord } from '../gtm/client.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { AppError } from '../lib/errors.js';
import { readState } from '../store/state.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import {
  keepAdditions,
  readSectionTable,
  renderTable,
  writeSectionTable,
  type MarkdownTable,
} from '../store/markdown.js';
import { clientNotePath, noteHeader, readNote, updateNote } from '../store/notes.js';
import { listPropertyNotes } from '../store/properties.js';
import { reportPath } from '../store/reports.js';
import { localDay } from '../store/today.js';
import type { ContainerContent } from './config-fingerprint.js';
import {
  cellsOf,
  draftFinder,
  HEADERS,
  lineOf,
  mergeLine,
  mergeTable,
  noteRows,
  sortRows,
  written,
  writtenCell,
  type Current,
  type Line,
} from './note.js';
import { EVENT_STATE_LABEL } from './states.js';
import { queryFilteredCatalog, readPropertyCatalog, type CatalogFilters, type CatalogRow } from './query.js';

/** Una línea por fila del catálogo, con lo que significa el evento. */
async function linesOf(rows: readonly CatalogRow[], linkBase = ''): Promise<Line[]> {
  const meaning = new Map((await listVocabulary()).events.map((event) => [event.name, event.description]));
  return rows.map((row) => lineOf(row, meaning.get(row.eventName) ?? 'Sin describir', linkBase));
}

async function tableOf(rows: readonly CatalogRow[], withProperty = false): Promise<MarkdownTable> {
  const lines = await linesOf(rows, '../');
  const table = sortRows(lines.map((line) => [...cellsOf(line), line.alias]));
  return {
    headers: [...(withProperty ? ['Propiedad'] : []), ...HEADERS],
    rows: table.map((cells) => {
      const alias = cells.pop()!;
      return [...(withProperty ? [alias] : []), ...cells].map(writtenCell);
    }),
  };
}

/** Una foto de lo que pasa el filtro, en los informes de cada cliente: sin propiedad, uno por cliente. */
export async function gtm_export_catalog(filters: CatalogFilters): Promise<{ files: string[]; events: number }> {
  const rows = await queryFilteredCatalog(filters);
  const { propertyAlias } = filters;
  const properties = propertyAlias ? [await getProperty(propertyAlias)] : await listProperties();
  const files: string[] = [];
  for (const client of new Set(properties.map((property) => property.client))) {
    const own = new Set(properties.filter((property) => property.client === client).map((property) => property.alias));
    const mine = rows.filter((row) => own.has(row.propertyAlias));
    const file = reportPath('catalog', client, propertyAlias);
    const table =
      mine.length > 0 ? renderTable(await tableOf(mine, !propertyAlias)) : 'Ningún evento cumple el filtro.';
    writeTextAtomic(
      file,
      `# Catálogo de eventos\n\nLeído de Google Tag Manager el ${localDay()}. Eventos: ${mine.length}.\n\n${table}\n`
    );
    files.push(file);
  }
  return { files, events: rows.length };
}

const CATALOG_INTRO =
  'Los eventos de Google Tag Manager, publicados o aprobados por publicar, con una tabla por propiedad. El plugin reescribe las tablas: para cambiar qué significa un dato, edita parameters.md; para describir un evento, glossary.md.';

export interface SavedCatalog {
  files: string[];
  events: number;
  /** Propiedades que no se pudieron leer: su tabla anterior queda igual. */
  notUpdated: Array<{ propertyAlias: string; reason: string }>;
}

/**
 * De qué constructores recibe cada propiedad de medición, entre las del cliente. Sus eventos comunes
 * van en una sola fila, en la tabla del constructor. Sale de la nota de propiedades, no de la
 * confirmación local: la tabla queda igual desde cualquier equipo.
 */
function buildersOf(properties: readonly GtmPropertyRecord[]): Map<string, string[]> {
  const own = new Set(properties.map((property) => property.alias));
  return new Map(
    listPropertyNotes().map((note) => [
      note.alias,
      note.receivesFrom.filter((alias) => alias !== note.alias && own.has(alias)),
    ])
  );
}

/** Propiedades que comparten filas: se escriben juntas o ninguna. */
function groupsOf(aliases: readonly string[], builders: ReadonlyMap<string, string[]>): string[][] {
  const groups: Array<Set<string>> = [];
  for (const alias of aliases) {
    const members = [alias, ...(builders.get(alias) ?? [])];
    const joined = groups.filter((group) => members.some((member) => group.has(member)));
    for (const group of joined) groups.splice(groups.indexOf(group), 1);
    groups.push(new Set([...members, ...joined.flatMap((group) => [...group])]));
  }
  return groups.map((group) => [...group]);
}

interface Read {
  property: GtmPropertyRecord;
  rows: CatalogRow[];
  live: tagmanager_v2.Schema$ContainerVersion | null;
}

/** El borrador solo se lee si la nota tiene algo pendiente que comprobar. */
async function readDrafts(property: GtmPropertyRecord): Promise<ContainerContent[]> {
  const client = getGtmClient();
  return Promise.all(
    (await client.listWorkspaces(property)).map(async ({ workspaceId }) => {
      const { tags, triggers, variables, templates } = await readWorkspace(client, property, workspaceId!);
      return { tag: tags, trigger: triggers, variable: variables, customTemplate: templates };
    })
  );
}

async function tablesOf(
  group: readonly Read[],
  builders: ReadonlyMap<string, string[]>,
  note: string
): Promise<(text: string) => Array<[string, MarkdownTable]>> {
  const lines = (await Promise.all(group.map(({ rows }) => linesOf(rows)))).flat();
  // Una fila por evento: primero dentro de cada propiedad y después hacia sus constructores.
  const byKey = new Map<string, Line>();
  const key = (alias: string, event: string) => `${alias}\n${event}`;
  for (const line of lines) {
    const known = byKey.get(key(line.alias, line.eventName));
    if (known) mergeLine(known, line);
    else byKey.set(key(line.alias, line.eventName), line);
  }
  for (const line of [...byKey.values()]) {
    const targets = (builders.get(line.alias) ?? []).flatMap((alias) => byKey.get(key(alias, line.eventName)) ?? []);
    if (targets.length === 0) continue;
    for (const target of targets) mergeLine(target, line);
    byKey.delete(key(line.alias, line.eventName));
  }

  const aliases = group.map(({ property }) => property.alias);
  const liveTags = new Set(
    group.flatMap(({ live }) => (live?.tag ?? []).map((tag) => written(stripAgentPrefix(tag.name ?? ''))))
  );
  const hasPending = aliases.some((alias) =>
    noteRows(readSectionTable(note, alias, HEADERS)).some((row) => row.Estado === EVENT_STATE_LABEL.pending)
  );
  const drafts = hasPending
    ? await Promise.all(group.map(async ({ property, live }) => draftFinder(live, await readDrafts(property))))
    : [];
  const current: Current = {
    liveTags,
    isDraft: (eventName, tags) => drafts.some((isDraft) => isDraft(eventName, tags)),
    isKnown: (eventName) =>
      readState().pendingItems.some(
        (item) =>
          aliases.includes(item.propertyAlias) &&
          item.entityType === 'tag' &&
          written(item.qaSpec?.expectedEvent ?? item.entityName) === eventName
      ),
  };
  const today = localDay();

  return (text) => {
    const old = new Map(aliases.map((alias) => [alias, noteRows(readSectionTable(text, alias, HEADERS))]));
    const fresh = [...byKey.values()];
    const everywhere = [...old.values()].flat();
    const names = new Set(fresh.map((line) => line.eventName));
    return aliases.map((alias) => {
      const here = fresh.filter((line) => line.alias === alias);
      // Una fila que ahora va en la tabla del constructor no se queda además en la suya.
      const own = (old.get(alias) ?? []).filter(
        (row) => here.some((line) => line.eventName === row.Evento) || !names.has(row.Evento)
      );
      const table = mergeTable(here, everywhere, own, current, today);
      const written = { headers: table.headers, rows: table.rows.map((row) => row.map(writtenCell)) };
      // Las filas son del plugin; una columna que agregó la persona sigue con su evento.
      return [alias, keepAdditions(readSectionTable(text, alias, HEADERS), written, () => true)];
    });
  };
}

/** Deja al día `<Cliente>/catalog.md`. La fecha de la nota vale para todo el cliente: se actualiza completo. */
export async function saveCatalog(propertyAlias?: string): Promise<SavedCatalog> {
  const all = await listProperties();
  const client = propertyAlias ? (await getProperty(propertyAlias)).client : null;
  const byClient = new Map<string, GtmPropertyRecord[]>();
  for (const property of all)
    if (client === null || property.client === client)
      byClient.set(property.client, [...(byClient.get(property.client) ?? []), property]);

  const result: SavedCatalog = { files: [], events: 0, notUpdated: [] };
  for (const [name, properties] of byClient) {
    const reads = new Map<string, Read>();
    const failed = new Map<string, string>();
    for (const property of properties) {
      try {
        const { rows, published } = await readPropertyCatalog(property, { full: true });
        reads.set(property.alias, { property, rows, live: published.live });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        failed.set(property.alias, error.message);
      }
    }
    const builders = buildersOf(properties);
    const file = clientNotePath(name, 'catalog');
    const note = readNote(file) ?? '';
    const writers: Array<(text: string) => Array<[string, MarkdownTable]>> = [];
    let isComplete = true;
    for (const group of groupsOf(
      properties.map((property) => property.alias),
      builders
    )) {
      const broken = group.find((alias) => failed.has(alias));
      if (broken) {
        isComplete = false;
        for (const alias of group)
          result.notUpdated.push({
            propertyAlias: alias,
            reason: failed.get(alias) ?? `Comparte filas con "${broken}", que no se pudo leer.`,
          });
        continue;
      }
      const members = group.map((alias) => reads.get(alias)!);
      try {
        writers.push(await tablesOf(members, builders, note));
        result.events += members.reduce((total, member) => total + member.rows.filter((row) => row.isLive).length, 0);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        isComplete = false;
        for (const alias of group) result.notUpdated.push({ propertyAlias: alias, reason: error.message });
      }
    }
    if (writers.length === 0) continue;
    updateNote(
      file,
      noteHeader('Catálogo de eventos', CATALOG_INTRO),
      (text) =>
        writers
          .flatMap((write) => write(text))
          .reduce((next, [alias, table]) => writeSectionTable(next, alias, table), text),
      { isVerified: isComplete }
    );
    result.files.push(file);
  }
  return result;
}
