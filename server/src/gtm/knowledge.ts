/**
 * Knowledge: el vocabulario propio de eventos y parámetros, en `glossary.md` de la
 * carpeta de notas. La persona puede editarlo ahí o pedírselo a Claude. Lo que no
 * tiene nombre propio usa la convención por defecto del plugin, que no se guarda en
 * las notas. Los eventos del estándar de ecommerce no se cambian desde el plugin.
 */
import { AppError } from '../lib/errors.js';
import { parseTable, readSection, writeSectionTable } from '../store/markdown.js';
import { glossaryPath, noteHeader, readNote, updateNote } from '../store/notes.js';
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
const levelOf = (name: string): KnowledgeEventProtectionLevel => LEVELS.get(name) ?? 'custom';

const REQUIRED_FOR_ECOMMERCE = new Set(
  DEFAULT_EVENTS.filter((event) => event.protectionLevel === 'ecommerce').flatMap((event) =>
    event.parameters.filter((parameter) => !isOptionalParameter(parameter)).map(parameterName)
  )
);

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

const eventsTable = (events: KnowledgeEventEntry[]) => ({
  headers: ['Evento', 'Descripción', 'Parámetros'],
  rows: events.map((event) => [
    `\`${event.name}\``,
    event.description,
    event.parameters.map((parameter) => `\`${parameter.name}\`${parameter.isOptional ? ' (opcional)' : ''}`).join(', '),
  ]),
});

const parametersTable = (parameters: KnowledgeParameterEntry[]) => ({
  headers: ['Parámetro', 'Descripción', 'Tipo'],
  rows: parameters.map((parameter) => [
    `\`${parameter.name}\``,
    parameter.description,
    parameter.type ? TYPES[parameter.type] : '',
  ]),
});

const withEvents = (text: string, events: KnowledgeEventEntry[]) =>
  writeSectionTable(text, 'Eventos', eventsTable(events));
const withParameters = (text: string, parameters: KnowledgeParameterEntry[]) =>
  writeSectionTable(text, 'Parámetros', parametersTable(parameters));

const initialNote = () =>
  withParameters(
    withEvents(
      noteHeader(
        'Knowledge',
        'Nombres propios de eventos y parámetros, comunes a todos tus clientes. Puedes editar estas tablas: lo que diga aquí manda sobre la convención por defecto del plugin, que se usa para todo lo demás. Un parámetro que no siempre llega se marca con (opcional).'
      ),
      []
    ),
    []
  );

const DEFAULT_PARAMETER_NAMES = new Set(DEFAULT_PARAMETERS.map((parameter) => parameter.name));

const noteFile = () => glossaryPath();

function parse(text: string): Knowledge {
  const warnings: string[] = [];
  const events: KnowledgeEventEntry[] = [];
  const parameters: KnowledgeParameterEntry[] = [];
  const parameterTable = parseTable(readSection(text, 'Parámetros') ?? '');
  const eventTable = parseTable(readSection(text, 'Eventos') ?? '');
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
    parameters.push({ name, description, type, protectedForEcommerce: REQUIRED_FOR_ECOMMERCE.has(name) });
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
  }
  return { events, parameters, warnings };
}

export async function listKnowledge(): Promise<Knowledge> {
  return parse(readNote(noteFile()) ?? initialNote());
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
  return {
    events: [...own.events, ...missing(defaultEvents(), own.events)],
    parameters: [...own.parameters, ...missing(defaultParameters(), own.parameters)],
    warnings: own.warnings,
  };
}

/** Lee la nota dentro del turno: un cambio que la persona hizo a mano no se pierde. */
function change(
  edit: (knowledge: Knowledge) => { events?: KnowledgeEventEntry[]; parameters?: KnowledgeParameterEntry[] }
): void {
  updateNote(noteFile(), initialNote(), (text) => {
    const next = edit(parse(text));
    let result = text;
    if (next.events) result = withEvents(result, next.events);
    if (next.parameters) result = withParameters(result, next.parameters);
    return result;
  });
}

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
    return { events: existing ? events.map((event) => (event === existing ? saved : event)) : [...events, saved] };
  });
  return saved;
}

export async function deleteKnowledgeEvent(name: string): Promise<void> {
  change(({ events }) => {
    const existing = events.find((event) => same(event.name, name));
    if (!existing) throw new AppError('VALIDATION_ERROR', `El evento "${name}" no está en Knowledge.`);
    if (existing.protectionLevel === 'ecommerce') {
      throw new AppError(
        'VALIDATION_ERROR',
        `"${existing.name}" es parte del estándar de ecommerce y no se puede borrar.`
      );
    }
    return { events: events.filter((event) => event !== existing) };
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
    const fixed = [input.name, input.newName ?? '']
      .map((name) => name.trim())
      .find((name) => REQUIRED_FOR_ECOMMERCE.has(name));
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
    const next = {
      parameters: existing ? parameters.map((item) => (item === existing ? saved : item)) : [...parameters, saved],
    };
    if (!existing || existing.name === name) return next;
    return {
      ...next,
      events: events.map((event) => ({
        ...event,
        parameters: event.parameters.map((item) => (item.name === existing.name ? { ...item, name } : item)),
      })),
    };
  });
  return saved;
}

export async function deleteKnowledgeParameter(name: string): Promise<void> {
  change(({ events, parameters }) => {
    if (REQUIRED_FOR_ECOMMERCE.has(name.trim()))
      throw new AppError(
        'VALIDATION_ERROR',
        `"${name.trim()}" es obligatorio en un evento de ecommerce y no se puede borrar.`
      );
    const existing = parameters.find((parameter) => same(parameter.name, name));
    if (!existing) throw new AppError('VALIDATION_ERROR', `El parámetro "${name}" no está en Knowledge.`);
    if (existing.protectedForEcommerce) {
      throw new AppError(
        'VALIDATION_ERROR',
        `"${existing.name}" es obligatorio en un evento de ecommerce y no se puede borrar.`
      );
    }
    return {
      parameters: parameters.filter((parameter) => parameter !== existing),
      events: events.map((event) => ({
        ...event,
        parameters: event.parameters.filter((item) => item.name !== existing.name),
      })),
    };
  });
}
