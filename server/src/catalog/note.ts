/**
 * Filas del catálogo y lo que se conserva de la nota al reescribirla. Parte de lo que se sabe de un
 * evento (historial, aprobaciones y pruebas) está solo en el equipo que hizo el trabajo: al regenerar
 * desde otro, sale de la nota anterior. Lo leído de ella solo vuelve a escribirse: no aprueba ni publica nada.
 */
import type { tagmanager_v2 } from 'googleapis';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { extractSdkEventName, extractTagEventName } from '../gtm/tagging-style.js';
import { cleanForReport } from '../lib/redact.js';
import { inertText, type MarkdownTable } from '../store/markdown.js';
import { localDay } from '../store/today.js';
import { readState, type PendingItem } from '../store/state.js';
import { testedFingerprint, type ContainerContent } from './config-fingerprint.js';
import type { CatalogRow } from './query.js';
import { EVENT_HEALTH_LABEL, EVENT_STATE_LABEL, type EventHealth, type EventState } from './states.js';
import { cleanRoute, isPersonalName, momentOf, responseOf, UNCONFIRMED, valuesText } from './wording.js';

export const HEADERS = [
  'Evento',
  'Qué mide',
  'Plataforma',
  'Tag',
  'Se activa con',
  'Datos',
  'Valores posibles',
  'Estado',
  'Fecha de cambio',
  'Salud',
  'Versión',
  'Requerimiento',
] as const;

/** Configuración del tag, no datos del evento. */
const SETTINGS = new Set([
  'eventName',
  'measurementId',
  'measurementIdOverride',
  'sendEcommerceData',
  'getEcommerceDataFrom',
  'html',
  'supportDocumentWrite',
  'enhancedUserId',
]);
/** Lo que se dice cuando no se sabe qué datos lleva: nunca pisa los nombres que la nota ya tenía. */
const IN_CODE = 'En el código del tag';
const NO_DATA = 'Ninguno';
const PAUSED_MARK = ` (${EVENT_STATE_LABEL.paused.toLowerCase()})`;

/** Cuánto vale cada origen de un valor cuando dos dicen cosas distintas. */
const RANK = { unknown: 0, evidence: 1, note: 2, fixed: 3, declared: 4 } as const;

interface Value {
  text: string;
  rank: number;
}

export interface Line {
  /** Propiedad en cuya tabla va. */
  alias: string;
  eventName: string;
  meaning: string;
  platforms: string[];
  tags: string[];
  activation: string[];
  data: string[];
  values: Map<string, Value>;
  status: EventState;
  since: string;
  health: EventHealth | null;
  versions: string[];
  requirement: string;
}

/** Como queda escrito en la nota: así se compara lo de hoy con lo que ya decía. */
export const written = (text: string): string => inertText(cleanForReport(text));
const OWN_LINK = /^\[[\w.-]+\]\((\.\.\/)?work\/[\w.-]+\/[\w.-]+\.md\)$/;
/** Las celdas de una fila: todo lo ajeno queda inerte; el enlace al requerimiento, que es del plugin, sigue. */
export const writtenCell = (cell: string): string => (OWN_LINK.test(cell) ? cell : written(cell));

export const requirementLink = (id: string, base = '') => `[${id}](${base}work/${id}/${id}.md)`;

/** Los pendientes aprobados de un tag, del más nuevo al más viejo. */
function approvedItems(row: CatalogRow): PendingItem[] {
  return readState()
    .pendingItems.filter(
      (item) =>
        item.propertyAlias === row.propertyAlias &&
        item.entityType === 'tag' &&
        item.entityId === row.tagId &&
        item.qaStatus === 'approved' &&
        !item.rejectedAt
    )
    .filter((item) => (row.status !== 'deleted' && !row.secondary) || item.qaSpec?.expectedEvent === row.eventName)
    .reverse();
}

export function dataNames(row: Pick<CatalogRow, 'parameters' | 'tagType'>, items: readonly PendingItem[]): string[] {
  const own = row.parameters.filter((parameter) => !SETTINGS.has(parameter.name));
  if (own.length > 0) return own.map(({ name, description }) => (description ? `${name}: ${description}` : name));
  // Con el SDK, los datos van en el código del tag: se conocen por su prueba.
  const config = items[0]?.qaSpec?.eventConfig as { parameters?: Array<{ key?: string; name?: string }> } | undefined;
  const names = (config?.parameters ?? []).flatMap((parameter) => parameter.key ?? parameter.name ?? []);
  if (names.length > 0) return names;
  return [row.tagType === 'html' ? IN_CODE : NO_DATA];
}

export const nameOf = (data: string) => data.split(':')[0]!.trim();
export const isGeneric = (data: readonly string[]) => data.every((item) => item === IN_CODE || item === NO_DATA);

export function valuesOf(
  row: Pick<CatalogRow, 'fixed'>,
  data: readonly string[],
  items: readonly PendingItem[]
): Map<string, Value> {
  const passed = items.flatMap((item) => (item.evidence ?? []).filter((evidence) => evidence.status === 'passed'));
  let names = [
    ...(isGeneric(data) ? [] : data.map(nameOf)),
    ...items.flatMap((item) => Object.keys(item.parameterValues ?? {})),
  ];
  if (names.length === 0) names = passed.flatMap((evidence) => Object.keys(evidence.parameters));
  return new Map(
    [...new Set(names)].map((name): [string, Value] => {
      const declared = items.find((item) => item.parameterValues?.[name])?.parameterValues![name];
      if (declared && !(declared.coverage === 'unconfirmed' && declared.values.length === 0))
        return [name, { text: valuesText(name, declared), rank: RANK.declared }];
      const fixed = row.fixed?.[name];
      if (fixed !== undefined)
        return [name, { text: valuesText(name, { values: [fixed], coverage: 'all' }), rank: RANK.fixed }];
      const seen = passed.flatMap((evidence) =>
        evidence.parameters[name] === undefined ? [] : [String(evidence.parameters[name])]
      );
      if (seen.length > 0 || isPersonalName(name))
        return [name, { text: valuesText(name, { values: seen, coverage: 'examples' }), rank: RANK.evidence }];
      return [name, { text: UNCONFIRMED, rank: RANK.unknown }];
    })
  );
}

function activationOf(row: CatalogRow, items: readonly PendingItem[]): string[] {
  const spec = items[0]?.qaSpec;
  const tested =
    items[0]?.evidence
      ?.filter((evidence) => evidence.status === 'passed')
      .map((evidence) => cleanRoute(evidence.route)) ?? [];
  const home = spec && cleanRoute(spec.baseUrl);
  const routes = [...new Set(tested.length > 0 ? tested : home && home !== '/' ? [home] : [])];
  return [
    momentOf(row),
    ...(routes.length > 0 ? [`Ruta: ${routes.join(', ')}`] : []),
    ...(spec?.simulate ?? []).map((rule) => `Respuesta: ${responseOf(rule)}`),
  ];
}

export function lineOf(row: CatalogRow, meaning: string, linkBase = ''): Line {
  const items = approvedItems(row);
  const data = dataNames(row, items);
  const requirement = items.find((item) => item.requirementId)?.requirementId;
  return {
    alias: row.propertyAlias,
    eventName: written(row.eventName),
    meaning,
    platforms: [row.platform],
    // El evento puede seguir activo con uno de sus tags en pausa.
    tags: [written(row.paused && row.status !== 'paused' ? `${row.tagName}${PAUSED_MARK}` : row.tagName)],
    activation: activationOf(row, items),
    data,
    values: valuesOf(row, data, items),
    status: row.status,
    since: row.stateSince ? localDay(row.stateSince) : '',
    health: row.healthText ? row.health : null,
    versions: row.containerVersionId ? [row.containerVersionId] : [],
    requirement: requirement ? requirementLink(requirement, linkBase) : '',
  };
}

const unique = (values: readonly string[]) => [...new Set(values)];
const STATE_WEIGHT: EventState[] = ['pending', 'active', 'paused', 'deleted'];
const HEALTH_WEIGHT: EventHealth[] = ['failed', 'degraded', 'no_data', 'ok'];
const latest = (a: string, b: string) => (a > b ? a : b);

/** Junta en una fila lo que distintos tags, o el distribuidor, dicen del mismo evento. */
export function mergeLine(into: Line, other: Line): void {
  into.platforms = unique([...into.platforms, ...other.platforms]);
  into.tags = unique([...into.tags, ...other.tags]);
  into.activation = unique([
    ...into.activation,
    ...other.activation.filter((line) => into.alias === other.alias || /^(Ruta|Respuesta):/.test(line)),
  ]);
  into.data = unique([...into.data, ...other.data]);
  if (!isGeneric(into.data)) into.data = into.data.filter((item) => item !== IN_CODE && item !== NO_DATA);
  for (const [name, value] of other.values)
    if (value.rank > (into.values.get(name)?.rank ?? -1)) into.values.set(name, value);
  if (STATE_WEIGHT.indexOf(other.status) < STATE_WEIGHT.indexOf(into.status)) {
    into.status = other.status;
    into.since = other.since;
  } else if (other.status === into.status) into.since = latest(into.since, other.since);
  if (other.health && (!into.health || HEALTH_WEIGHT.indexOf(other.health) < HEALTH_WEIGHT.indexOf(into.health)))
    into.health = other.health;
  into.versions = unique([
    ...into.versions,
    ...other.versions.map((version) => (into.alias === other.alias ? version : `${other.alias}: ${version}`)),
  ]);
  into.requirement ||= other.requirement;
}

export function cellsOf(line: Line): string[] {
  return [
    line.eventName,
    line.meaning,
    line.platforms.join(' · '),
    line.tags.join('\n'),
    line.activation.join('\n'),
    line.data.join('\n'),
    [...line.values].map(([name, value]) => `${name}: ${value.text}`).join('\n'),
    EVENT_STATE_LABEL[line.status],
    line.since,
    line.health ? EVENT_HEALTH_LABEL[line.health] : '',
    line.versions.join(' · '),
    line.requirement,
  ];
}

export type NoteRow = Record<(typeof HEADERS)[number], string>;

/** Las filas de una tabla leída con `readSectionTable`. */
export function noteRows(table: MarkdownTable | null): NoteRow[] {
  return (table?.rows ?? []).map(
    (cells) => Object.fromEntries(HEADERS.map((header, i) => [header, cells[i] ?? ''])) as NoteRow
  );
}

const lines = (cell: string) => cell.split('\n').filter(Boolean);
const tagsOf = (row: NoteRow) => lines(row.Tag).map((tag) => tag.replace(PAUSED_MARK, ''));
const statusOf = (label: string) =>
  (Object.keys(EVENT_STATE_LABEL) as EventState[]).find((state) => EVENT_STATE_LABEL[state] === label);

/** Lo que GTM dice hoy de las propiedades de una fila, para no depender solo de la nota. */
export interface Current {
  /** Hay un borrador, en algún workspace, que hace ese evento distinto de lo publicado. */
  isDraft: (eventName: string, tags: string[]) => boolean;
  /** Este equipo sabe en qué quedó ese evento: su estado vale más que el de la nota. */
  isKnown: (eventName: string) => boolean;
  liveTags: ReadonlySet<string>;
}

export function draftFinder(
  live: ContainerContent | null,
  workspaces: readonly ContainerContent[]
): Current['isDraft'] {
  return (eventName, tags) =>
    workspaces.some((content) =>
      (content.tag ?? []).some(
        (tag: tagmanager_v2.Schema$Tag) =>
          (tags.includes(written(stripAgentPrefix(tag.name ?? ''))) ||
            written(extractTagEventName(tag) ?? extractSdkEventName(tag) ?? '') === eventName) &&
          testedFingerprint(content, tag.tagId!) !== (live && testedFingerprint(live, tag.tagId!))
      )
    );
}

/** Completa la fila nueva con lo que la anterior sabía y este equipo no. */
function keepKnown(line: Line, old: NoteRow, current: Current): void {
  if (
    old.Estado === EVENT_STATE_LABEL.pending &&
    line.status !== 'pending' &&
    !current.isKnown(line.eventName) &&
    current.isDraft(line.eventName, tagsOf(old))
  ) {
    line.status = 'pending';
    line.since = '';
  }
  const isSameState = old.Estado === EVENT_STATE_LABEL[line.status];
  if (isSameState) line.since ||= old['Fecha de cambio'];
  // La salud de otro equipo vale mientras sea la misma versión.
  if (isSameState && old['Versión'] === line.versions.join(' · ') && (!line.health || line.health === 'no_data')) {
    const known = HEALTH_WEIGHT.find((health) => EVENT_HEALTH_LABEL[health] === old.Salud);
    if (known) line.health = known;
  }
  line.requirement ||= old.Requerimiento;
  if (isGeneric(line.data) && !isGeneric(lines(old.Datos))) line.data = lines(old.Datos);
  for (const prefix of ['Ruta:', 'Respuesta:']) {
    if (!line.activation.some((item) => item.startsWith(prefix)))
      line.activation.push(...lines(old['Se activa con']).filter((item) => item.startsWith(prefix)));
  }
  const names = new Set([...line.values.keys(), ...(isGeneric(line.data) ? [] : line.data.map(nameOf))]);
  for (const entry of lines(old['Valores posibles'])) {
    const separator = entry.indexOf(': ');
    const [name, text] = [entry.slice(0, separator), entry.slice(separator + 2)];
    // Un parámetro que el evento ya no lleva no vuelve.
    if (separator < 0 || text === UNCONFIRMED || !(names.has(name) || isGeneric(line.data))) continue;
    if ((line.values.get(name)?.rank ?? -1) < RANK.note) line.values.set(name, { text, rank: RANK.note });
  }
}

const ESTADO = HEADERS.indexOf('Estado');
const rank = (row: string[]) => Object.values(EVENT_STATE_LABEL).indexOf(row[ESTADO]!);
export const sortRows = (rows: string[][]) =>
  [...rows].sort((a, b) => rank(a) - rank(b) || a[0]!.localeCompare(b[0]!, 'es'));

/**
 * La tabla de una propiedad: las filas de hoy y, de la nota, las que este equipo no puede deducir.
 * `old` trae también las de su distribuidor, para las filas que ahora van juntas.
 */
export function mergeTable(
  fresh: readonly Line[],
  old: readonly NoteRow[],
  own: readonly NoteRow[],
  current: Current,
  today: string
): MarkdownTable {
  const names = new Set(fresh.map((line) => line.eventName));
  for (const line of fresh) {
    // La de su propia tabla; si todavía no tiene, la del distribuidor.
    const named = (rows: readonly NoteRow[]) => rows.filter((row) => row.Evento === line.eventName);
    for (const previous of named(own).length > 0 ? named(own) : named(old)) keepKnown(line, previous, current);
  }
  // Un tag que hoy sale en otra fila cambió de evento: no sostiene la fila anterior.
  const shownTags = new Set(fresh.flatMap((line) => line.tags.map((tag) => tag.replace(PAUSED_MARK, ''))));
  const kept = own.flatMap((row): string[][] => {
    if (names.has(row.Evento)) return [];
    const cells = HEADERS.map((header) => row[header]);
    const state = statusOf(row.Estado);
    if (state === 'deleted') return [cells];
    if (state === 'pending')
      return !current.isKnown(row.Evento) && current.isDraft(row.Evento, tagsOf(row)) ? [cells] : [];
    if (tagsOf(row).some((tag) => current.liveTags.has(tag) && !shownTags.has(tag))) return [cells];
    // Estaba publicado y ya no está.
    const gone: NoteRow = { ...row, Estado: EVENT_STATE_LABEL.deleted, 'Fecha de cambio': today, Salud: '' };
    return [HEADERS.map((header) => gone[header])];
  });
  return { headers: [...HEADERS], rows: sortRows([...fresh.map(cellsOf), ...kept]) };
}
