/** Contenedores de cada cliente, en `<Cliente>/containers.md`: una sección por propiedad. */
import { AppError } from '../lib/errors.js';
import {
  keepAdditions,
  listSections,
  readSection,
  readSectionTable,
  removeSection,
  writeSection,
  writeSectionTable,
} from './markdown.js';
import { clientNotePath, listClients, noteHeader, readNote, updateNote } from './notes.js';

export interface PropertyNote {
  alias: string;
  client: string;
  accountId: string;
  containerId: string;
  containerPublicId: string | null;
  baseUrl: string | null;
  description: string | null;
  taggingStyles: Array<'sdk' | 'native'>;
  disconnected: boolean;
  roles: Array<'builder' | 'tracking'>;
  scopeType: 'domain' | 'subdomain' | 'routes';
  scopeHost: string | null;
  scopeRoutes: string[];
  receivesFrom: string[];
  ga4PropertyId: string | null;
  measurementId: string | null;
  timezone: string | null;
  /** Otras propiedades de GA4 a las que envía, como `300000001 G-ABC1234`. Solo las usa el análisis del cliente. */
  otherGa4: string[];
}

const INTRO =
  'Contenedores de Google Tag Manager del cliente, con su función y su propiedad de GA4. Puedes corregir estas tablas: si cambias el contenedor o sus roles, el plugin te pedirá confirmarlos antes de escribir en GTM.';

const LABELS = {
  containerPublicId: 'Contenedor',
  accountId: 'ID de cuenta',
  containerId: 'ID interno',
  baseUrl: 'Sitio',
  description: 'Descripción',
  taggingStyles: 'Estilos de etiquetado',
  disconnected: 'Estado',
  roles: 'Roles',
  scopeType: 'Alcance',
  scopeHost: 'Dominio',
  scopeRoutes: 'Rutas',
  receivesFrom: 'Recibe eventos de',
  ga4PropertyId: 'Propiedad de GA4',
  measurementId: 'ID de medición',
  timezone: 'Zona horaria',
  otherGa4: 'Otras propiedades de GA4',
} as const satisfies Partial<Record<keyof PropertyNote, string>>;

const STATES = { on: 'conectado', off: 'desconectado' } as const;
const STYLES = { sdk: 'SDK', native: 'nativo' } as const;
const ROLES = { builder: 'constructor', tracking: 'distribuidor' } as const;
const SCOPES = { domain: 'dominio', subdomain: 'subdominio', routes: 'rutas' } as const;

const list = (value: string) =>
  value
    .split(/[·,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
const normal = (value: string) => value.trim().toLowerCase();

function decode<K extends string>(names: Record<K, string>, value: string, label: string, alias: string): K {
  const key = (Object.keys(names) as K[]).find((candidate) => normal(names[candidate]) === normal(value));
  if (!key) {
    throw new AppError(
      'VALIDATION_ERROR',
      `En las notas de "${alias}", ${label} dice "${value}". Usa: ${Object.values(names).join(', ')}.`
    );
  }
  return key;
}

const HEADERS = ['Concepto', 'Valor'];
const OWN_ROWS = new Set(Object.values(LABELS).map(normal));
const isOwnRow = (name: string) => OWN_ROWS.has(normal(name));

function toRows(note: PropertyNote): string[][] {
  const joined = (values: string[]) => values.join(' · ');
  const values: Record<keyof typeof LABELS, string> = {
    containerPublicId: note.containerPublicId ?? '',
    accountId: note.accountId,
    containerId: note.containerId,
    baseUrl: note.baseUrl ?? '',
    description: note.description ?? '',
    taggingStyles: joined(note.taggingStyles.map((style) => STYLES[style])),
    disconnected: note.disconnected ? STATES.off : STATES.on,
    roles: joined(note.roles.map((role) => ROLES[role])),
    scopeType: SCOPES[note.scopeType],
    scopeHost: note.scopeHost ?? '',
    scopeRoutes: joined(note.scopeRoutes),
    receivesFrom: joined(note.receivesFrom),
    ga4PropertyId: note.ga4PropertyId ?? '',
    measurementId: note.measurementId ?? '',
    timezone: note.timezone ?? '',
    otherGa4: joined(note.otherGa4),
  };
  // La fila de otras GA4 solo aparece en quien las tiene.
  return (Object.keys(LABELS) as Array<keyof typeof LABELS>)
    .filter((key) => key !== 'otherGa4' || values[key])
    .map((key) => [LABELS[key], values[key]]);
}

function fromSection(client: string, alias: string, text: string): PropertyNote | null {
  const table = readSectionTable(text, alias, HEADERS);
  if (!table) return null;
  const cells = new Map(table.rows.map((row) => [normal(row[0] ?? ''), row[1] ?? '']));
  const get = (key: keyof typeof LABELS) => cells.get(normal(LABELS[key]))?.trim() ?? '';
  const accountId = get('accountId');
  const containerId = get('containerId');
  // Una sección que la persona escribió para sí misma no es un contenedor.
  if (!accountId && !containerId) return null;
  if (!/^\d+$/.test(accountId) || !/^\d+$/.test(containerId)) {
    throw new AppError('VALIDATION_ERROR', `En las notas de "${alias}" falta un ID válido de cuenta o de contenedor.`);
  }
  const styles = list(get('taggingStyles')).map((style) => decode(STYLES, style, LABELS.taggingStyles, alias));
  return {
    alias,
    client,
    accountId,
    containerId,
    containerPublicId: get('containerPublicId') || null,
    baseUrl: get('baseUrl') || null,
    description: get('description') || null,
    taggingStyles: styles.length > 0 ? [...new Set(styles)] : ['sdk'],
    disconnected:
      decode(
        STATES,
        get('disconnected').replace(/^((?:des)?conectad)a$/i, '$1o') || STATES.on,
        LABELS.disconnected,
        alias
      ) === 'off',
    roles: [...new Set(list(get('roles')).map((role) => decode(ROLES, role, LABELS.roles, alias)))],
    scopeType: get('scopeType') ? decode(SCOPES, get('scopeType'), LABELS.scopeType, alias) : 'domain',
    scopeHost: get('scopeHost') || null,
    scopeRoutes: list(get('scopeRoutes')),
    receivesFrom: list(get('receivesFrom')),
    ga4PropertyId: get('ga4PropertyId') || null,
    measurementId: get('measurementId') || null,
    timezone: get('timezone') || null,
    otherGa4: list(get('otherGa4')),
  };
}

const fileFor = (client: string) => clientNotePath(client, 'containers');

export function listPropertyNotes(): PropertyNote[] {
  const notes: PropertyNote[] = [];
  for (const client of listClients()) {
    const text = readNote(fileFor(client));
    if (text === null) continue;
    for (const alias of listSections(text)) {
      const note = fromSection(client, alias, text);
      if (!note) continue;
      const repeated = notes.find((other) => other.alias === alias);
      if (repeated) {
        throw new AppError(
          'VALIDATION_ERROR',
          `"${alias}" está dos veces en las notas (${repeated.client} y ${client}). Cambia el nombre de una de las dos secciones.`
        );
      }
      notes.push(note);
    }
  }
  return notes;
}

export const findPropertyNote = (alias: string) => listPropertyNotes().find((note) => note.alias === alias) ?? null;

export function assertAlias(alias: string): string {
  const clean = alias.trim();
  if (
    !clean ||
    clean.length > 60 ||
    /[\r\n#|·,]|^container:/.test(clean) ||
    clean in {} ||
    clean.toLowerCase() === 'todas' ||
    // Una propiedad de antes que ya lo tiene se sigue usando.
    (clean.includes(';') && !findPropertyNote(clean))
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${alias}" no sirve como nombre de propiedad. No uses comas, punto y coma, barras verticales ni saltos de línea.`
    );
  }
  return clean;
}

export function savePropertyNote(note: PropertyNote): void {
  assertAlias(note.alias);
  updateNote(fileFor(note.client), noteHeader('Contenedores', INTRO), (text) =>
    writeSectionTable(
      text,
      note.alias,
      keepAdditions(readSectionTable(text, note.alias, HEADERS), { headers: HEADERS, rows: toRows(note) }, isOwnRow)
    )
  );
}

/** La sección entera con otro nombre, con lo que la persona escribió en ella. La anterior queda hasta que se quite. */
export function copyPropertyNote({ alias, client }: Pick<PropertyNote, 'alias' | 'client'>, newAlias: string): void {
  assertAlias(newAlias);
  updateNote(fileFor(client), noteHeader('Contenedores', INTRO), (text) => {
    // Las propiedades ya se descartaron antes: con ese título solo puede haber algo escrito por la persona.
    if (readSection(text, newAlias) !== null)
      throw new AppError(
        'VALIDATION_ERROR',
        `La nota de contenedores ya tiene una sección «${newAlias}» escrita a mano. Elige otro nombre o cambia ese título.`
      );
    return writeSection(text, newAlias, () => readSection(text, alias) ?? '');
  });
}

export function deletePropertyNote(note: Pick<PropertyNote, 'alias' | 'client'>): void {
  updateNote(fileFor(note.client), noteHeader('Contenedores', INTRO), (text) => removeSection(text, note.alias));
}
