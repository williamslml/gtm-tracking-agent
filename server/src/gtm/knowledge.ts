/**
 * Knowledge: el vocabulario propio de eventos y parámetros, en `glossary.md` de la
 * carpeta de notas. La persona puede editarlo ahí o pedírselo a Claude. Lo que no
 * tiene nombre propio usa la convención por defecto del plugin, que no se guarda en
 * las notas. Los eventos del estándar de ecommerce no se cambian desde el plugin.
 */
import { AppError } from '../lib/errors.js';
import { readSectionTable, writeSectionTable } from '../store/markdown.js';
import { glossaryPath, noteHeader, readNote, updateNote } from '../store/notes.js';
import { editTable, shownRule } from './client-notes.js';
import { isInstructionLike } from './style.js';
import { isOptionalParameter, DEFAULT_EVENTS, DEFAULT_PARAMETERS, parameterName } from './default-vocabulary.js';

export const MAX_KNOWLEDGE_EVENTS = 150;
export const MAX_KNOWLEDGE_PARAMETERS = 150;
const MAX_DESCRIPTION = 200;

export type ParameterType = 'text' | 'number' | 'currency' | 'date' | 'product_list';
export type KnowledgeEventProtectionLevel = 'ecommerce' | 'standard' | 'custom';

export interface KnowledgeEventEntry {
  name: string;
  description: string;
  protectionLevel: KnowledgeEventProtectionLevel;
  parameters: Array<{ name: string; isOptional: boolean }>;
}

export interface KnowledgeParameterEntry {
  name: string;
  description: string;
  type: ParameterType | null;
  /** Obligatorio en un evento de ecommerce: no se edita ni se borra desde el plugin. */
  protectedForEcommerce: boolean;
}

export interface Knowledge {
  events: KnowledgeEventEntry[];
  parameters: KnowledgeParameterEntry[];
  /** Filas de la nota que no se pudieron usar, para avisarle a la persona. */
  warnings: string[];
}

const TYPES: Record<ParameterType, string> = {
  text: 'texto',
  number: 'número',
  currency: 'moneda',
  date: 'fecha',
  product_list: 'lista de productos',
};

const LEVELS = new Map(DEFAULT_EVENTS.map((event) => [event.name, event.protectionLevel]));
/** GA4 distingue mayúsculas: `Purchase` no es el evento del estándar, pero tampoco puede ser uno propio. */
const levelOf = (name: string): KnowledgeEventProtectionLevel => LEVELS.get(name.trim().toLowerCase()) ?? 'custom';

const REQUIRED_FOR_ECOMMERCE = new Set(
  DEFAULT_EVENTS.filter((event) => event.protectionLevel === 'ecommerce').flatMap((event) =>
    event.parameters.filter((parameter) => !isOptionalParameter(parameter)).map(parameterName)
  )
);

const isRequired = (name: string) => REQUIRED_FOR_ECOMMERCE.has(name.trim().toLowerCase());
const isMiscased = (name: string) => name !== name.toLowerCase();

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const bare = (value: string) => value.replace(/`/g, '').trim();

const defaultEvents = (): KnowledgeEventEntry[] =>
  DEFAULT_EVENTS.map((event) => ({
    name: event.name,
    description: event.description,
    protectionLevel: event.protectionLevel,
    parameters: event.parameters.map((parameter) => ({
      name: parameterName(parameter),
      isOptional: isOptionalParameter(parameter),
    })),
  }));

const defaultParameters = (): KnowledgeParameterEntry[] =>
  DEFAULT_PARAMETERS.map((parameter) => ({
    ...parameter,
    protectedForEcommerce: REQUIRED_FOR_ECOMMERCE.has(parameter.name),
  }));

const EVENTS = { heading: 'Eventos', headers: ['Evento', 'Descripción', 'Parámetros'] };
const PARAMETERS = { heading: 'Parámetros', headers: ['Parámetro', 'Descripción', 'Tipo'] };

const eventCells = (event: KnowledgeEventEntry) => [
  `\`${event.name}\``,
  event.description,
  event.parameters.map((parameter) => `\`${parameter.name}\`${parameter.isOptional ? ' (opcional)' : ''}`).join(', '),
];
const parameterCells = (parameter: KnowledgeParameterEntry) => [
  `\`${parameter.name}\``,
  parameter.description,
  parameter.type ? TYPES[parameter.type] : '',
];

/** Sin `from` es nueva; sin `to` se borra. */
interface Edit<T> {
  from?: T;
  to?: T;
}

/**
 * Cambia solo las filas afectadas y, de ellas, solo las celdas que cambian: una fila repetida, un tipo que
 * no se reconoce o una columna de más son de la persona.
 */
function applyEdits<T extends { name: string }>(
  text: string,
  { heading, headers }: typeof EVENTS,
  cellsOf: (entry: T) => string[],
  edits: Array<Edit<T>>
): string {
  return editTable(text, heading, headers, (saved) => {
    let rows = saved;
    for (const { from, to } of edits) {
      const isSame = (row: string[]) => from !== undefined && same(bare(row[0] ?? ''), from.name);
      if (!to) rows = rows.filter((row) => !isSame(row));
      else if (!from) rows = [...rows, cellsOf(to)];
      else {
        const [before, after] = [cellsOf(from), cellsOf(to)];
        const first = rows.findIndex(isSame);
        rows = rows.map((row, index) => {
          if (!isSame(row)) return row;
          // De una fila repetida solo cambia el nombre.
          const isChanged = (i: number) => after[i] !== before[i] && (i === 0 || index === first);
          return row.map((cell, i) => (i < after.length && isChanged(i) ? after[i]! : cell));
        });
      }
    }
    return rows;
  });
}

const initialNote = () =>
  [EVENTS, PARAMETERS].reduce(
    (text, { heading, headers }) => writeSectionTable(text, heading, { headers, rows: [] }),
    noteHeader(
      'Knowledge',
      'Nombres propios de eventos y parámetros, comunes a todos tus clientes. Puedes editar estas tablas: lo que diga aquí manda sobre la convención por defecto del plugin, que se usa para todo lo demás. Un parámetro que no siempre llega se marca con (opcional).'
    )
  );

const DEFAULT_PARAMETER_NAMES = new Set(DEFAULT_PARAMETERS.map((parameter) => parameter.name));

const noteFile = () => glossaryPath();

const miscased = (what: string, name: string) =>
  `${what} "${name}" del estándar de ecommerce se escribe "${name.toLowerCase()}": se usa ese. Puedes borrar la fila.`;

function parse(text: string): Knowledge {
  const warnings: string[] = [];
  const events: KnowledgeEventEntry[] = [];
  const parameters: KnowledgeParameterEntry[] = [];
  const parameterTable = readSectionTable(text, PARAMETERS.heading, PARAMETERS.headers);
  const eventTable = readSectionTable(text, EVENTS.heading, EVENTS.headers);
  if (!eventTable) warnings.push('Falta la tabla «Eventos» en glossary.md.');
  if (!parameterTable) warnings.push('Falta la tabla «Parámetros» en glossary.md.');

  for (const [rawName = '', description = '', rawType = ''] of parameterTable?.rows ?? []) {
    const name = bare(rawName);
    if (!name) continue;
    if (parameters.some((item) => same(item.name, name))) {
      warnings.push(`El parámetro "${name}" está repetido: se usa el primero.`);
      continue;
    }
    const type = (Object.keys(TYPES) as ParameterType[]).find((key) => same(TYPES[key], rawType)) ?? null;
    if (rawType && !type)
      warnings.push(`El tipo "${rawType}" de "${name}" no se reconoce. Usa: ${Object.values(TYPES).join(', ')}.`);
    parameters.push({ name, description, type, protectedForEcommerce: isRequired(name) });
    if (isRequired(name) && isMiscased(name)) warnings.push(miscased('El parámetro', name));
  }

  for (const [rawName = '', description = '', rawParameters = ''] of eventTable?.rows ?? []) {
    const name = bare(rawName);
    if (!name) continue;
    if (events.some((item) => same(item.name, name))) {
      warnings.push(`El evento "${name}" está repetido: se usa el primero.`);
      continue;
    }
    const linked = new Map<string, { name: string; isOptional: boolean }>();
    for (const part of rawParameters.split(/[,\n]/)) {
      const parameter = bare(part.replace(/\(opcional\)/i, ''));
      if (!parameter) continue;
      linked.set(parameter, { name: parameter, isOptional: /\(opcional\)/i.test(part) });
      if (!parameters.some((item) => item.name === parameter) && !DEFAULT_PARAMETER_NAMES.has(parameter))
        warnings.push(`"${name}" usa el parámetro "${parameter}", que no está en la tabla «Parámetros».`);
    }
    events.push({ name, description, protectionLevel: levelOf(name), parameters: [...linked.values()] });
    if (levelOf(name) === 'ecommerce' && isMiscased(name)) warnings.push(miscased('El evento', name));
  }
  return { events, parameters, warnings };
}

/** La nota se comparte: lo que parece una orden no se devuelve, y la nota queda como estaba. */
export async function listKnowledge(): Promise<Knowledge> {
  const { events, parameters, warnings } = parse(readNote(noteFile()) ?? initialNote());
  const isShown = ({ name }: { name: string }) => !isInstructionLike(name);
  const described = <T extends { description: string }>(item: T): T => ({
    ...item,
    description: shownRule(item.description),
  });
  const shown = {
    events: events
      .filter(isShown)
      .map((event) => ({ ...described(event), parameters: event.parameters.filter(isShown) })),
    parameters: parameters.filter(isShown).map(described),
  };
  const hidden = events.length + parameters.length - shown.events.length - shown.parameters.length;
  return {
    ...shown,
    warnings: [
      ...warnings.filter((warning) => !isInstructionLike(warning)),
      ...(hidden > 0 ? [`${hidden} fila(s) de glossary.md parecen instrucciones: no se usan.`] : []),
    ],
  };
}

/** La convención del plugin: se usa cuando la persona no da un nombre y Knowledge no tiene uno propio. */
export const defaultVocabulary = (): Pick<Knowledge, 'events' | 'parameters'> => ({
  events: defaultEvents(),
  parameters: defaultParameters(),
});

/** Todo lo que cuenta como nombre conocido: lo propio manda y la convención por defecto completa lo demás. */
export async function listVocabulary(): Promise<Knowledge> {
  const own = await listKnowledge();
  const missing = <T extends { name: string }>(defaults: T[], mine: T[]) =>
    defaults.filter((item) => !mine.some((other) => same(other.name, item.name)));
  // Lo del estándar escrito con otras mayúsculas no tapa al nombre que GA4 espera.
  const events = own.events.filter((event) => event.protectionLevel !== 'ecommerce' || !isMiscased(event.name));
  const parameters = own.parameters.filter((item) => !item.protectedForEcommerce || !isMiscased(item.name));
  return {
    events: [...events, ...missing(defaultEvents(), events)],
    parameters: [...parameters, ...missing(defaultParameters(), parameters)],
    warnings: own.warnings,
  };
}

/** Lee la nota dentro del turno: un cambio que la persona hizo a mano no se pierde. */
function change(
  edit: (knowledge: Knowledge) => {
    events?: Array<Edit<KnowledgeEventEntry>>;
    parameters?: Array<Edit<KnowledgeParameterEntry>>;
  }
): void {
  updateNote(noteFile(), initialNote(), (text) => {
    const { events = [], parameters = [] } = edit(parse(text));
    let result = text;
    if (events.length > 0) result = applyEdits(result, EVENTS, eventCells, events);
    if (parameters.length > 0) result = applyEdits(result, PARAMETERS, parameterCells, parameters);
    return result;
  });
}

/** Los eventos que usan un parámetro, con ese parámetro renombrado o quitado. */
const eventsWith = (events: KnowledgeEventEntry[], parameter: string, name: string | null) =>
  events
    .filter((event) => event.parameters.some((item) => same(item.name, parameter)))
    .map((from) => ({
      from,
      to: {
        ...from,
        parameters: from.parameters.flatMap((item) =>
          same(item.name, parameter) ? (name ? [{ ...item, name }] : []) : [item]
        ),
      },
    }));

function assertName(name: string, what: string): string {
  const clean = name.trim();
  if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(clean)) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${name}" no sirve como nombre de ${what} en GA4: empieza con una letra y usa solo letras, números y guion bajo, hasta 40 caracteres.`
    );
  }
  return clean;
}

function assertDescription(description: string): string {
  const clean = description.trim();
  if (!clean || clean.length > MAX_DESCRIPTION) {
    throw new AppError('VALIDATION_ERROR', `La descripción debe tener entre 1 y ${MAX_DESCRIPTION} caracteres.`);
  }
  return clean;
}

export interface KnowledgeEventInput {
  name: string;
  newName?: string;
  description?: string;
  parameters?: Array<{ name: string; isOptional?: boolean }>;
}

/** Agrega el evento, o cambia el que ya existe con ese nombre. */
export async function saveKnowledgeEvent(input: KnowledgeEventInput): Promise<KnowledgeEventEntry> {
  let saved!: KnowledgeEventEntry;
  change(({ events, parameters }) => {
    const existing = events.find((event) => same(event.name, input.name));
    const fixed = [input.name, input.newName ?? ''].find((name) => levelOf(name.trim()) === 'ecommerce');
    if (fixed)
      throw new AppError(
        'VALIDATION_ERROR',
        `"${fixed.trim()}" es parte del estándar de ecommerce y no se puede cambiar.`
      );
    const name = input.newName
      ? assertName(input.newName, 'evento')
      : (existing?.name ?? assertName(input.name, 'evento'));
    if (events.some((event) => event !== existing && same(event.name, name))) {
      throw new AppError('VALIDATION_ERROR', `Ya existe un evento llamado "${name}".`);
    }
    if (!existing && events.length >= MAX_KNOWLEDGE_EVENTS) {
      throw new AppError('VALIDATION_ERROR', `Knowledge admite hasta ${MAX_KNOWLEDGE_EVENTS} eventos.`);
    }
    const linked = input.parameters?.map((item) => {
      const parameter = [...parameters, ...defaultParameters()].find((candidate) => same(candidate.name, item.name));
      if (!parameter)
        throw new AppError(
          'VALIDATION_ERROR',
          `El parámetro "${item.name}" no está en Knowledge ni en la convención por defecto. Agrégalo primero.`
        );
      return { name: parameter.name, isOptional: item.isOptional ?? false };
    });
    // Editar un evento de la convención por defecto crea la versión propia a partir de él.
    const base = existing ?? defaultEvents().find((event) => same(event.name, input.name));
    saved = {
      name,
      description:
        input.description !== undefined || !base ? assertDescription(input.description ?? '') : base.description,
      protectionLevel: levelOf(name),
      parameters: linked ?? base?.parameters ?? [],
    };
    return { events: [{ from: existing, to: saved }] };
  });
  return saved;
}

export async function deleteKnowledgeEvent(name: string): Promise<void> {
  change(({ events }) => {
    const existing = events.find((event) => same(event.name, name));
    if (!existing) throw new AppError('VALIDATION_ERROR', `El evento "${name}" no está en Knowledge.`);
    if (existing.protectionLevel === 'ecommerce' && !isMiscased(existing.name)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `"${existing.name}" es parte del estándar de ecommerce y no se puede borrar.`
      );
    }
    return { events: [{ from: existing }] };
  });
}

export async function saveKnowledgeParameter(input: {
  name: string;
  newName?: string;
  description?: string;
  type?: ParameterType | null;
}): Promise<KnowledgeParameterEntry> {
  let saved!: KnowledgeParameterEntry;
  change(({ events, parameters }) => {
    const existing = parameters.find((parameter) => same(parameter.name, input.name));
    const fixed = [input.name, input.newName ?? ''].map((name) => name.trim()).find(isRequired);
    if (fixed)
      throw new AppError(
        'VALIDATION_ERROR',
        `"${fixed}" es obligatorio en un evento de ecommerce y no se puede cambiar.`
      );
    // Editar un parámetro de la convención por defecto crea el propio a partir de él.
    const base = existing ?? defaultParameters().find((parameter) => same(parameter.name, input.name));
    const name = input.newName
      ? assertName(input.newName, 'parámetro')
      : (existing?.name ?? assertName(input.name, 'parámetro'));
    if (parameters.some((parameter) => parameter !== existing && same(parameter.name, name))) {
      throw new AppError('VALIDATION_ERROR', `Ya existe un parámetro llamado "${name}".`);
    }
    if (!existing && parameters.length >= MAX_KNOWLEDGE_PARAMETERS) {
      throw new AppError('VALIDATION_ERROR', `Knowledge admite hasta ${MAX_KNOWLEDGE_PARAMETERS} parámetros.`);
    }
    saved = {
      name,
      description:
        input.description !== undefined || !base ? assertDescription(input.description ?? '') : base.description,
      type: input.type !== undefined ? input.type : (base?.type ?? null),
      protectedForEcommerce: false,
    };
    return {
      parameters: [{ from: existing, to: saved }],
      events: existing && existing.name !== name ? eventsWith(events, existing.name, name) : [],
    };
  });
  return saved;
}

export async function deleteKnowledgeParameter(name: string): Promise<void> {
  change(({ events, parameters }) => {
    const required = (item: string) =>
      new AppError('VALIDATION_ERROR', `"${item}" es obligatorio en un evento de ecommerce y no se puede borrar.`);
    const existing = parameters.find((parameter) => same(parameter.name, name));
    if (!existing) {
      if (isRequired(name)) throw required(name.trim());
      throw new AppError('VALIDATION_ERROR', `El parámetro "${name}" no está en Knowledge.`);
    }
    if (existing.protectedForEcommerce && !isMiscased(existing.name)) throw required(existing.name);
    // Borrar `Currency` no quita `currency` de los eventos: es el nombre que vale.
    return {
      parameters: [{ from: existing }],
      events: existing.protectedForEcommerce ? [] : eventsWith(events, existing.name, null),
    };
  });
}
