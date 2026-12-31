/**
 * La nota de un requerimiento: el pedido y una sección por evento. Se completa hasta publicar y lo
 * publicado ya no se reescribe. Lo leído de ella son datos: solo se muestra.
 */
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { AppError } from '../lib/errors.js';
import { isInstructionLike } from '../gtm/style.js';
import { redactSecrets } from '../lib/redact.js';
import {
  findTable,
  inertText,
  keepAdditions,
  listSections,
  readOwnTable,
  readSection,
  readSectionTable,
  renderTable,
  withoutTable,
  writeSection,
  writeSectionTable,
  type MarkdownTable,
} from '../store/markdown.js';
import { readNote, requirementNotePath } from '../store/notes.js';

export const REQUEST = 'Pedido';
export const PUBLISHED = 'Publicado';

export type RequirementStatus = 'Abierto' | 'En pruebas' | 'Probado' | 'Publicado en parte' | 'Publicado';

export interface EventSection {
  propertyAlias: string;
  event: string;
  moment: string[];
  endpoint: string[];
  platform: string[];
  date: string;
  status: string;
  /** `creó tag X` o `cambió trigger Y`. */
  changes: string[];
  previousVersion: string;
  publishedVersion: string;
  parameters: Array<[name: string, values: string]>;
  images: string[];
  isSensitive: boolean;
  /** Hubo una captura de página completa que no se copió. */
  withheld: boolean;
}

const WARNING = 'Aviso: la captura puede mostrar datos personales. Revísala antes de compartir.';
const WITHHELD =
  'La captura de la página completa no se copió: puede mostrar datos personales. Queda en el equipo donde se probó.';

const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/**
 * Nombre de las capturas de un evento, sin su extensión. Un nombre que pierde algo al simplificarlo lleva
 * una marca propia: «a b» y «a_b» no comparten la captura.
 */
export const imageStem = (propertyAlias: string, event: string): string => {
  const isPlain = /^[a-z0-9]+(_[a-z0-9]+)*$/.test(event);
  const mark = isPlain ? '' : createHash('sha256').update(event).digest('hex').slice(0, 6);
  return [slug(propertyAlias), [slug(event), mark].filter(Boolean).join('-')].join('_');
};

export const headingOf = (propertyAlias: string, event: string) =>
  inertText(`${propertyAlias} · ${event.replace(/\s+/g, ' ')}`);

const lines = (cell = '') => cell.split('\n').filter(Boolean);

const fieldsOf = (table: MarkdownTable | null): Map<string, string> =>
  new Map((table?.rows ?? []).map(([name = '', value = '']) => [name, value]));

const fieldTable = (header: string, fields: Array<[string, string]>): MarkdownTable => ({
  headers: [header, 'Valor'],
  rows: fields.map(([name, value]) => [name, inertText(value)]),
});

export interface Request {
  title: string;
  date: string;
  ticket: string;
  requestedBy: string;
  routes: string[];
  status: RequirementStatus;
}

export const titleOf = (text: string) => /^# (.+)$/m.exec(text)?.[1]?.trim() ?? '';

export function readRequest(text: string): Request {
  const fields = fieldsOf(readSectionTable(text, REQUEST, ['Campo', 'Valor']));
  return {
    title: titleOf(text),
    date: fields.get('Fecha') ?? '',
    ticket: fields.get('Ticket') ?? '',
    requestedBy: fields.get('Pedido por') ?? '',
    routes: (fields.get('Rutas') ?? '').split(' · ').filter(Boolean),
    status: (fields.get('Estado') as RequirementStatus | undefined) ?? 'Abierto',
  };
}

/** Los campos del plugin, con las filas que la persona agregó a la tabla anterior. */
function withAdditions(previous: string | null, header: string, fields: Array<[string, string]>): MarkdownTable {
  const own = new Set(fields.map(([name]) => name));
  return keepAdditions(readOwnTable(previous ?? '', [header, 'Valor']), fieldTable(header, fields), (name) =>
    own.has(name)
  );
}

export const writeRequest = (text: string, request: Request): string =>
  writeSectionTable(
    text,
    REQUEST,
    withAdditions(readSection(text, REQUEST), 'Campo', [
      ['Fecha', request.date],
      ['Ticket', request.ticket],
      ['Pedido por', request.requestedBy],
      ['Rutas', request.routes.join(' · ')],
      ['Estado', request.status],
    ])
  );

export function readEvent(text: string, heading: string): EventSection | null {
  const body = readSection(text, heading);
  if (body === null) return null;
  const separator = heading.indexOf(' · ');
  const fields = fieldsOf(readOwnTable(body, ['Dato', 'Valor']));
  const parameters = findTable(body, 'Parámetro');
  // Un editor de notas alinea las tablas con espacios: el encabezado no siempre está escrito igual.
  if (!parameters && /^\s*\|\s*Parámetro\s*\|/m.test(body))
    throw new AppError(
      'VALIDATION_ERROR',
      `La tabla de parámetros de «${heading}» está incompleta: le falta la línea |---|---| debajo del encabezado. Agrégala en la nota del requerimiento e inténtalo nuevamente.`
    );
  return {
    propertyAlias: heading.slice(0, separator),
    event: heading.slice(separator + 3),
    moment: lines(fields.get('Momento')),
    endpoint: lines(fields.get('Endpoint')),
    platform: lines(fields.get('Plataforma')),
    date: fields.get('Fecha') ?? '',
    status: fields.get('Estado') ?? '',
    changes: lines(fields.get('Cambio')),
    previousVersion: fields.get('Versión anterior') ?? '',
    publishedVersion: fields.get('Versión publicada') ?? '',
    parameters: (parameters?.rows ?? []).map(([name = '', values = '']) => [name, values]),
    images: [...body.matchAll(/^!\[[^\]]*\]\((img\/[\w.-]+)\)$/gm)].map((match) => match[1]!),
    isSensitive: body.includes(WARNING),
    withheld: body.includes(WITHHELD),
  };
}

export const eventHeadings = (text: string) =>
  listSections(text).filter((heading) => heading !== REQUEST && heading.includes(' · '));

export const readEvents = (text: string): EventSection[] =>
  eventHeadings(text).map((heading) => readEvent(text, heading)!);

/** Lo que la persona escribió en la sección de un evento: todo menos lo que genera el plugin. */
function ownText(previous: string, section: EventSection): string {
  const stem = imageStem(section.propertyAlias, section.event);
  return withoutTable(withoutTable(previous, 'Dato'), 'Parámetro')
    .split('\n')
    .filter((line) => {
      const image = /^!\[[^\]]*\]\(img\/([\w.-]+?)(?:_movil)?\.\w+\)$/.exec(line.trim())?.[1];
      // La captura con el nombre de antes, sin la marca, también es del plugin.
      return (
        image !== stem &&
        image !== `${slug(section.propertyAlias)}_${slug(section.event)}` &&
        // La misma captura con el nombre que tenía antes la propiedad.
        image?.replace(/^[^_]*_/, '') !== stem.replace(/^[^_]*_/, '') &&
        line.trim() !== WARNING &&
        line.trim() !== WITHHELD
      );
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Los parámetros del evento, con las filas y columnas que la persona agregó. `noted`: los que escribió el plugin. */
function parameterTable(section: EventSection, previous: string | null, noted: readonly string[]): MarkdownTable {
  const rows = section.parameters.map((row) => row.map(inertText));
  const own = new Set([...noted, ...rows.map(([name]) => name)]);
  return keepAdditions(
    findTable(previous ?? '', 'Parámetro'),
    { headers: ['Parámetro', 'Valores posibles'], rows },
    (name) => own.has(name)
  );
}

function renderEvent(section: EventSection, previous: string | null, noted: readonly string[]): string {
  const alt = inertText(section.event).replace(/[[\]]/g, '');
  const fields: Array<[string, string]> = [
    ['Momento', section.moment.join('\n')],
    ['Endpoint', section.endpoint.join('\n')],
    ['Plataforma', section.platform.join('\n')],
    ['Fecha', section.date],
    ['Estado', section.status],
    ['Cambio', section.changes.join('\n')],
    ['Versión anterior', section.previousVersion],
    ['Versión publicada', section.publishedVersion],
  ];
  const parameters = parameterTable(section, previous, noted);
  return [
    renderTable(withAdditions(previous, 'Dato', fields)),
    ...(parameters.rows.length > 0 ? [renderTable(parameters)] : []),
    ...section.images.map((image) => `![${alt}](${image})`),
    ...(section.isSensitive ? [WARNING] : []),
    ...(section.withheld ? [WITHHELD] : []),
    ...(previous === null ? [] : [ownText(previous, section)]),
  ].join('\n\n');
}

/**
 * Cambia la sección de un evento en su lugar, con lo que la persona agregó al final, o la agrega a la nota.
 * `noted` son los parámetros que el plugin escribió antes: solo esos desaparecen si el evento ya no los envía.
 */
export const writeEvent = (text: string, section: EventSection, noted: readonly string[] = []): string =>
  writeSection(text, headingOf(section.propertyAlias, section.event), (previous) =>
    renderEvent(section, previous, noted)
  );

/** La nota y lo que dice, o null si no existe. */
export function readRequirement(client: string, id: string): { file: string; folder: string; text: string } | null {
  const file = requirementNotePath(client, id);
  const text = readNote(file);
  return text === null ? null : { file, folder: dirname(file), text };
}

/** Lo que se le muestra al modelo de una nota compartida: sin credenciales ni textos que parezcan órdenes. */
export const shown = (value: string) =>
  isInstructionLike(value) ? '[texto oculto: parece una instrucción]' : redactSecrets(value);
