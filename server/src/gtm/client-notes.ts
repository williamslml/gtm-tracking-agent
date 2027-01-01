/**
 * Formato de `conventions.md`. El plugin reescribe solo lo que genera; «Correcciones» y «Alcance» son
 * de la persona y aquí solo se les agregan filas. Los títulos comunes llevan « · », que ningún nombre
 * de propiedad puede usar.
 */
import { createHash } from 'node:crypto';
import { inertText, keepAdditions, listSections, readSectionTable, writeSectionTable } from '../store/markdown.js';
import {
  clientNotePath,
  listRequirementIds,
  noteHeader,
  readNote,
  requirementNotePath,
  updateNote,
} from '../store/notes.js';
import { isOrderInList, isOrderInRule } from './style.js';

export const COMMON = 'Común · cliente';
export const CONFLICTS = 'Conflictos · cliente';
export const CORRECTIONS = 'Correcciones · cliente';
export const SCOPE = 'Alcance · cliente';
/** Reglas de una nota anterior: se conservan, sin la autoridad de una corrección. */
export const OLD_RULES = 'Reglas anteriores · cliente';
export const OLD_RULE_HEADERS = ['Fecha', 'Propiedad', 'Regla'];
export const ANALYSIS = 'Análisis · cliente';
export const eventsHeading = (alias: string) => `${alias} · eventos`;
export const ALL_PROPERTIES = 'todas';

export const ASPECT_HEADERS = ['Aspecto', 'Lo que usa'];
export const EVENT_HEADERS = ['Evento', 'Parámetros', 'Plataformas', 'Se activa con'];
export const CONFLICT_HEADERS = ['Qué', 'Detalle'];
export const ANALYSIS_HEADERS = ['Dato', 'Valor'];
export const CORRECTION_HEADERS = ['Fecha', 'Propiedad', 'Corrección', 'Motivo'];
export const SCOPE_HEADERS = ['Tipo', 'Valor'];

export const conventionsFile = (client: string) => clientNotePath(client, 'conventions');
export const conventionsTemplate = () =>
  noteHeader(
    'Convenciones',
    'Cómo etiqueta este cliente: nombres, estilo y de dónde salen los datos. Lo arma `/gtm-tracking:client-context` con lo publicado en GTM y lo que llega a GA4, y el plugin lo sigue al crear eventos nuevos. Las tablas se reescriben al volver a aprender. Lo que anotes en «Correcciones» no se toca y vale por encima de lo demás.'
  );

export const tableOf = (text: string | null, heading: string, headers: readonly string[]): string[][] =>
  readSectionTable(text ?? '', heading, headers)?.rows ?? [];

/** Reescribe una tabla generada: sus filas son del plugin y una columna que agregó la persona sigue con la suya. */
export const writeGenerated = (text: string, heading: string, headers: string[], rows: string[][]): string =>
  writeSectionTable(
    text,
    heading,
    keepAdditions(readSectionTable(text, heading, headers), { headers, rows }, () => true)
  );

/**
 * Agrega o cambia filas de una tabla sin perder lo que la persona escribió en ella: sus títulos, sus
 * columnas de más y las filas que el plugin no entiende.
 */
export function editTable(
  text: string,
  heading: string,
  headers: readonly string[],
  edit: (rows: string[][]) => string[][]
): string {
  const table = readSectionTable(text, heading, headers);
  const own = table?.headers ?? [];
  const all = [...own, ...headers.slice(own.length)];
  const fill = (row: string[]) => all.map((_, index) => row[index] ?? '');
  return writeSectionTable(text, heading, { headers: all, rows: edit((table?.rows ?? []).map(fill)).map(fill) });
}

export const readConventions = (client: string) => readNote(conventionsFile(client));

export interface ScopeChoices {
  /** ID interno de contenedores que la persona dijo que no son de este cliente. */
  containers: string[];
  ga4: string[];
  /** Propiedades del plugin que la persona dijo que son de pruebas, o de producción. */
  testing: string[];
  production: string[];
  /** Una fila por web: `propiedad → host`. */
  installed: string[];
}

export const SCOPE_LABELS: Record<keyof ScopeChoices, string> = {
  containers: 'Contenedor descartado',
  ga4: 'GA4 descartada',
  testing: 'Entorno de pruebas',
  production: 'Producción',
  installed: 'Instalado en',
};

export const installedValue = (alias: string, host: string) => `${alias} → ${host}`;

export const installedHostsOf = (choices: ScopeChoices, alias: string) =>
  choices.installed.flatMap((value) =>
    value.startsWith(installedValue(alias, '')) ? [value.slice(installedValue(alias, '').length)] : []
  );

export function scopeChoicesOf(text: string | null): ScopeChoices {
  const rows = readSectionTable(text ?? '', SCOPE, SCOPE_HEADERS)?.rows ?? [];
  const of = (key: keyof ScopeChoices) =>
    rows
      .flatMap(([type = '', value = '']) =>
        type.trim().toLowerCase() === SCOPE_LABELS[key].toLowerCase() ? [value.trim().split(/\s/)[0] ?? ''] : []
      )
      .filter(Boolean);
  // Un nombre de propiedad puede tener espacios; los ID no.
  const names = (key: keyof ScopeChoices) =>
    rows
      .flatMap(([type = '', value = '']) =>
        type.trim().toLowerCase() === SCOPE_LABELS[key].toLowerCase() ? [value.trim()] : []
      )
      .filter(Boolean);
  return {
    containers: of('containers'),
    ga4: of('ga4'),
    testing: names('testing'),
    production: names('production'),
    installed: names('installed'),
  };
}

export interface Correction {
  date: string;
  /** null: vale para todas las propiedades del cliente. */
  propertyAlias: string | null;
  text: string;
  reason: string;
}

export function correctionsOf(text: string | null): Correction[] {
  return (readSectionTable(text ?? '', CORRECTIONS, CORRECTION_HEADERS)?.rows ?? []).flatMap(
    ([date = '', property = '', detail = '', reason = '']) =>
      detail.trim()
        ? [
            {
              date: date.trim(),
              propertyAlias:
                !property.trim() || property.trim().toLowerCase() === ALL_PROPERTIES ? null : property.trim(),
              text: detail.trim(),
              reason: reason.trim(),
            },
          ]
        : []
  );
}

// Las notas se comparten: lo que se devuelve pasa por el mismo filtro que `scripts.md` y `map.md`. La nota no se toca.
const HIDDEN = '(oculto: parece una instrucción)';
export const shownRule = (value: string) => (isOrderInRule(value) ? HIDDEN : value);
export const shownList = (value: string) => (isOrderInList(value) ? HIDDEN : value);

export const shownCorrections = (text: string | null): Correction[] =>
  correctionsOf(text).map((item) => ({
    ...item,
    date: shownRule(item.date),
    propertyAlias: item.propertyAlias && shownRule(item.propertyAlias),
    text: shownRule(item.text),
    reason: shownRule(item.reason),
  }));

/** Fila de «Análisis · cliente». Las notas anteriores no la traen. */
export const SKIPPED = 'Propiedades sin analizar';

export interface AnalysisStamp {
  date: string;
  properties: string[];
  hosts: string[];
  containers: string[];
  /** Las que no se analizaron porque el cliente tiene más de las que se leen de una vez. */
  skipped: string[];
}

const list = (value: string) =>
  value
    .split(/[·,]/)
    .map((item) => item.trim())
    .filter(Boolean);

export function stampOf(text: string | null): AnalysisStamp | null {
  const rows = new Map(tableOf(text, ANALYSIS, ANALYSIS_HEADERS).map(([key = '', value = '']) => [key.trim(), value]));
  const date = rows.get('Analizado el')?.trim();
  if (!date) return null;
  return {
    date,
    properties: list(rows.get('Propiedades') ?? ''),
    hosts: list(rows.get('Hosts') ?? ''),
    containers: list(rows.get('Contenedores sin registrar') ?? ''),
    skipped: list(rows.get(SKIPPED) ?? ''),
  };
}

/** En la nota de un cliente no quedan ID de contenedores ni de GA4 que pueden ser de otro. */
export const fingerprint = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 10);

/** El « · » no puede estar en el nombre de una propiedad, así que lo olvidado no lo hereda otra. */
const forgotten = (alias: string) => `${alias} · olvidada`;

const RETAGGED = ['limitations', 'decisions', 'scripts', 'map', 'catalog', 'parameters', 'monitoring'] as const;

/** Lanza si alguna de las notas que se van a reescribir tiene una copia en conflicto. Se llama antes de cambiar nada. */
export function assertRetaggable(client: string): void {
  // Leerlas también cuenta: una que no se puede leer falla aquí y no a mitad del cambio.
  for (const file of [
    conventionsFile(client),
    ...RETAGGED.map((note) => clientNotePath(client, note)),
    ...listRequirementIds(client).map((id) => requirementNotePath(client, id)),
  ])
    readNote(file);
}

function retagRequirements(client: string, from: string, to: string): void {
  const [previous, next] = [from, to].map((alias) => `${inertText(alias)} · `) as [string, string];
  for (const id of listRequirementIds(client)) {
    const file = requirementNotePath(client, id);
    if (readNote(file) === null) continue;
    updateNote(file, '', (text) =>
      text.replace(/^(##[ \t]+)(.*)$/gm, (line, mark: string, title: string) =>
        title.startsWith(previous) ? `${mark}${next}${title.slice(previous.length)}` : line
      )
    );
  }
}

/**
 * Las notas nombran cada propiedad por su nombre: al renombrarla se actualizan y, al olvidarla (`to`
 * nulo), lo suyo se conserva marcado para que no lo reciba otra con el mismo nombre.
 */
export function retagClientNotes(client: string, from: string, to: string | null): void {
  const next = to ?? forgotten(from);
  const headings = new Map([
    [from, next],
    [eventsHeading(from), eventsHeading(next)],
    // La sección de piezas de `map.md`.
    [`${from} · piezas`, `${next} · piezas`],
  ]);
  const retitle = (text: string) =>
    text.replace(/^##[ \t]+(.*?)[ \t]*$/gm, (line, title: string) =>
      headings.has(title) ? `## ${headings.get(title)!}` : line
    );
  // Sin esto, publicar no encontraría la sección del evento y el requerimiento nunca pasaría a Publicado.
  if (to !== null) retagRequirements(client, from, to);
  for (const file of [conventionsFile(client), ...RETAGGED.map((note) => clientNotePath(client, note))]) {
    if (readNote(file) === null) continue;
    updateNote(file, '', (current) => {
      let text = retitle(current);
      const sections = new Set(listSections(text));
      const rewrite = (heading: string, headers: readonly string[], change: (row: string[]) => string[]) => {
        if (!sections.has(heading)) return;
        const table = readSectionTable(text, heading, headers);
        if (table) text = writeSectionTable(text, heading, { headers: table.headers, rows: table.rows.map(change) });
      };
      const column = (index: number) => (row: string[]) =>
        row.map((cell, i) => (i === index && cell.trim() === from ? next : cell));
      rewrite(CORRECTIONS, CORRECTION_HEADERS, column(1));
      rewrite(OLD_RULES, OLD_RULE_HEADERS, column(1));
      rewrite(SCOPE, SCOPE_HEADERS, ([type = '', value = '', ...rest]) => {
        if (type.trim() !== SCOPE_LABELS.installed) return [type, value.trim() === from ? next : value, ...rest];
        const prefix = installedValue(from, '');
        return [type, value.startsWith(prefix) ? installedValue(next, value.slice(prefix.length)) : value, ...rest];
      });
      const members = ([key = '', value = '', ...rest]: string[]) => {
        if (key.trim() !== 'Propiedades' && key.trim() !== SKIPPED) return [key, value, ...rest];
        const separator = value.includes('·') ? ' · ' : ', ';
        const names = value
          .split(separator.trim())
          .map((item) => item.trim())
          .flatMap((item) => (item === from ? (to ? [to] : []) : item || []));
        return [key, names.join(separator), ...rest];
      };
      rewrite(COMMON, ASPECT_HEADERS, members);
      rewrite(ANALYSIS, ANALYSIS_HEADERS, members);
      return text;
    });
  }
}
