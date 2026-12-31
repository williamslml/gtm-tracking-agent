/**
 * Carpeta de notas de la persona, normalmente en Google Drive:
 *
 *   workspace-gtm-tracking/
 *     glossary.md                vocabulario propio de eventos y parámetros (Knowledge)
 *     <Cliente>/containers.md    sus contenedores, roles y GA4
 *     <Cliente>/conventions.md   cómo etiqueta
 *     <Cliente>/scripts.md       cómo arma su código propio
 *     <Cliente>/map.md           acción, GA4 y plataformas
 *     <Cliente>/decisions.md     decisiones tomadas, con su motivo
 *     <Cliente>/limitations.md   lo que el sitio o el contenedor impiden
 *     <Cliente>/catalog.md       todos sus eventos publicados
 *     <Cliente>/parameters.md    qué significa cada parámetro
 *     <Cliente>/monitoring.md    los eventos que se vigilan
 *     <Cliente>/reports/         auditorías, monitoreo y exportaciones
 *     <Cliente>/work/<id>/       un requerimiento: <id>.md y sus capturas en img/
 *
 * Todo lo que se guarda aquí es `.md`, salvo esas capturas. Se relee antes de cada escritura y solo se cambia la tabla que corresponde.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import { readNoteIfExists, withFileTurn, writeTextAtomic } from './atomic-file.js';
import { readState, updateState } from './state.js';
import { localDay } from './today.js';

export const NOTES_FOLDER_NAME = 'workspace-gtm-tracking';
export const PREVIOUS_NOTES_FOLDER_NAME = 'GTM Tracking Agent';

const isDirectory = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const isNamed = (path: string, name: string) => basename(path).toLowerCase() === name.toLowerCase();

/** Las dos ubicaciones que puede tener la carpeta general junto a `folder`, o null si no es ninguna de las dos. */
export function notesFolderPair(folder: string): { current: string; previous: string } | null {
  if (!isNamed(folder, NOTES_FOLDER_NAME) && !isNamed(folder, PREVIOUS_NOTES_FOLDER_NAME)) return null;
  return {
    current: join(dirname(folder), NOTES_FOLDER_NAME),
    previous: join(dirname(folder), PREVIOUS_NOTES_FOLDER_NAME),
  };
}

export function assertOneNotesFolder(folder: string): void {
  const pair = notesFolderPair(folder);
  if (!pair || !isDirectory(pair.current) || !isDirectory(pair.previous)) return;
  throw new AppError(
    'CONFIG_ERROR',
    `Hay dos carpetas de notas, las dos a la vez: ${pair.current} y ${pair.previous}. No se elige ninguna para no perder cambios: junta en la primera lo que vale, cambia el nombre de la segunda e inténtalo nuevamente.`
  );
}

/** Sin carpeta elegida, las notas quedan en la carpeta de datos del plugin. */
export function notesRoot(): string {
  const configured = readState().notesFolder;
  if (!configured) return dataPath('notas');
  assertOneNotesFolder(configured);
  if (existsSync(configured)) return configured;
  // Otra persona del equipo la renombró: es la misma carpeta con su nombre actual.
  const renamed = notesFolderPair(configured)?.current;
  if (renamed && isDirectory(renamed)) return setNotesFolder(renamed);
  // Si Drive está cerrado no se empieza de cero en otro lugar.
  throw new AppError(
    'CONFIG_ERROR',
    `No se encuentra la carpeta de notas: ${configured}. Abre Google Drive para computadoras o elige otra carpeta.`
  );
}

/** Dónde puede haber una unidad de Google Drive para computadoras. */
function driveBases(): string[] {
  const letters = process.platform === 'win32' ? [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`) : [];
  const cloud = join(homedir(), 'Library', 'CloudStorage');
  return [...letters, homedir(), ...subfolders(cloud).filter((path) => basename(path).startsWith('GoogleDrive-'))];
}

/** Un atajo a una carpeta compartida puede ser un enlace: cuenta lo que termina siendo una carpeta. */
function subfolders(folder: string): string[] {
  try {
    return readdirSync(folder)
      .map((name) => join(folder, name))
      .filter((path) => isDirectory(path));
  } catch {
    // Una unidad sin permiso de lectura o desconectada no detiene la búsqueda.
    return [];
  }
}

export interface NotesFolderSearch {
  /** Carpetas generales que ya existen. */
  found: string[];
  /** Las que todavía tienen el nombre anterior. */
  previous: string[];
  /** Dónde se puede usar o crear: tu unidad y cada unidad compartida. */
  options: string[];
}

/** Busca la carpeta general en la unidad propia y en las compartidas. Solo mira, no crea nada. */
export function findNotesFolders(bases = driveBases()): NotesFolderSearch {
  const own = bases.flatMap((base) => ['Mi unidad', 'My Drive'].map((name) => join(base, name))).filter(isDirectory);
  const shared = bases.flatMap((base) =>
    ['Unidades compartidas', 'Shared drives'].flatMap((name) => subfolders(join(base, name)))
  );
  const units = [...own, ...shared];
  const candidates = units.flatMap((unit) => [unit, ...subfolders(unit)]);
  return {
    found: candidates.filter((path) => isNamed(path, NOTES_FOLDER_NAME)),
    previous: candidates.filter((path) => isNamed(path, PREVIOUS_NOTES_FOLDER_NAME)),
    options: units.map((unit) => join(unit, NOTES_FOLDER_NAME)),
  };
}

/** Cambia el nombre de la carpeta anterior sin tocar su contenido. */
export function renamePreviousNotesFolder(previous: string, current: string): void {
  try {
    renameSync(previous, current);
  } catch (error) {
    // Otro equipo pudo renombrarla a la vez.
    if (!isDirectory(current)) {
      throw new AppError(
        'CONFIG_ERROR',
        `No se pudo renombrar ${previous}. Cierra los archivos que tengas abiertos ahí o sigue usándola con ese nombre.`,
        { cause: error }
      );
    }
  }
}

export function setNotesFolder(folder: string): string {
  if (!isAbsolute(folder)) throw new AppError('VALIDATION_ERROR', 'Indica la ruta completa de la carpeta.');
  const root = resolve(folder);
  if (!isDirectory(root)) {
    throw new AppError('VALIDATION_ERROR', `No existe la carpeta ${root}. Créala o elige otra.`);
  }
  updateState((state) => {
    state.notesFolder = root;
  });
  return root;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function validClientName(name: string): string {
  const clean = name.trim();
  const hasControl = [...clean].some((char) => char.charCodeAt(0) < 32);
  if (
    !clean ||
    clean.length > 80 ||
    /[<>:"/\\|?*]/.test(clean) ||
    hasControl ||
    /^[._]/.test(clean) ||
    clean.endsWith('.') ||
    RESERVED.test(clean)
  ) {
    throw new AppError(
      'VALIDATION_ERROR',
      `"${name}" no sirve como nombre de cliente. Usa letras, números y espacios.`
    );
  }
  return clean;
}

/** Una carpeta que la persona puso junto a las de los clientes, con un nombre que no puede ser uno. */
function isClientName(name: string): boolean {
  try {
    return validClientName(name) === name;
  } catch {
    return false;
  }
}

/**
 * Un nombre de cliente es una sola carpeta: nunca una ruta. Si ya hay una que se lee igual, con otras mayúsculas o
 * con la tilde guardada aparte como hace macOS, es esa: si no, un cliente quedaría repartido en dos.
 */
export function assertClientName(name: string, root = notesRoot()): string {
  const clean = validClientName(name);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return clean;
  }
  if (names.includes(clean)) return clean;
  const key = (text: string) => text.normalize('NFC').toLowerCase();
  return names.find((other) => key(other) === key(clean) && isDirectory(join(root, other))) ?? clean;
}

export function listClients(): string[] {
  const root = notesRoot();
  if (!existsSync(root)) return [];
  return subfolders(root)
    .map((path) => basename(path))
    .filter((name) => !/^[._]/.test(name) && isClientName(name))
    .sort((a, b) => a.localeCompare(b, 'es'));
}

/** Carpetas que no se leen porque su nombre no puede ser el de un cliente, para avisarlas. */
export const ignoredClientFolders = (): string[] =>
  subfolders(notesRoot()).filter((path) => !/^[._]/.test(basename(path)) && !isClientName(basename(path)));

export function clientPath(client: string, ...parts: string[]): string {
  const root = notesRoot();
  return join(root, assertClientName(client, root), ...parts);
}

/** Nombre de cada nota y, a la derecha, dónde estaba antes: una carpeta con los nombres anteriores se renombra sola al usarla. */
const CLIENT_NOTES = {
  containers: ['containers.md', 'knowledge/containers.md'],
  conventions: ['conventions.md', 'knowledge/convenciones.md'],
  decisions: ['decisions.md', 'knowledge/decisiones.md'],
  limitations: ['limitations.md', null],
  scripts: ['scripts.md', null],
  map: ['map.md', null],
  catalog: ['catalog.md', 'knowledge/catalogo.md'],
  parameters: ['parameters.md', 'knowledge/eventos.md'],
  monitoring: ['monitoring.md', 'knowledge/monitoreo.md'],
} as const;
export type ClientNote = keyof typeof CLIENT_NOTES;
export const noteName = (note: ClientNote): string => CLIENT_NOTES[note][0];
export const GLOSSARY_NOTE = 'glossary.md';

function removeIfEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // Con algo adentro, o si ya no existe, se deja como está.
  }
}

/**
 * Pasa una nota o una carpeta de su ubicación anterior a la actual, sin tocar su contenido.
 * Con las dos a la vez no elige: una nota vieja podría tener cambios que la nueva no.
 */
function adopt(current: string, previous: string, { isFolder = false } = {}): string {
  if (!existsSync(previous)) return current;
  if (existsSync(current)) {
    if (isFolder) return current;
    throw new AppError(
      'CONFIG_ERROR',
      `Hay dos notas para lo mismo: ${current} y ${previous}. Deja en la primera lo que vale y borra la segunda.`
    );
  }
  mkdirSync(dirname(current), { recursive: true });
  try {
    renameSync(previous, current);
  } catch (error) {
    // Otra sesión pudo renombrarla a la vez.
    if (!existsSync(current))
      throw new AppError(
        'CONFIG_ERROR',
        `No se pudo renombrar ${previous} a ${current}. Cierra el archivo si está abierto e inténtalo nuevamente.`,
        { cause: error }
      );
  }
  removeIfEmpty(dirname(previous));
  return current;
}

/** Lo que Drive agrega al nombre cuando dos equipos guardan la misma nota a la vez. */
const COPY_SUFFIX = /^(?: \(\d+\)| ?[([][^\])]*conflic[^\])]*[\])])$/i;

function copiesOf(file: string): string[] {
  const folder = dirname(file);
  const stem = basename(file, '.md').toLowerCase();
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .filter((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith(stem) && lower.endsWith('.md') && COPY_SUFFIX.test(name.slice(stem.length, -3));
    })
    .map((name) => join(folder, name));
}

/** Con una copia al lado no se sabe cuál vale: se detiene antes de leer o escribir. */
function assertNoCopies(file: string): string {
  const copies = copiesOf(file);
  if (copies.length === 0) return file;
  throw new AppError(
    'CONFIG_ERROR',
    `Google Drive dejó una copia en conflicto de una nota: ${copies.join(', ')}, junto a ${file}. No se elige ninguna: pasa a la nota lo que valga de la copia, borra la copia e inténtalo nuevamente.`
  );
}

export function clientNotePath(client: string, note: ClientNote): string {
  const [name, previous] = CLIENT_NOTES[note];
  const current = clientPath(client, name);
  return assertNoCopies(previous ? adopt(current, clientPath(client, ...previous.split('/'))) : current);
}

export const glossaryPath = (): string =>
  assertNoCopies(adopt(join(notesRoot(), GLOSSARY_NOTE), join(notesRoot(), 'knowledge.md')));

/** Fecha, ticket si lo hay y descripción. Es el nombre de la carpeta y de su nota, y no cambia. */
export const REQUIREMENT_ID = /^\d{4}-\d{2}-\d{2}_(?:[A-Za-z0-9-]+_)?[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function requirementNotePath(client: string, id: string): string {
  if (!REQUIREMENT_ID.test(id))
    throw new AppError('VALIDATION_ERROR', `"${id}" no es un requerimiento. Búscalo con gtm_get_requirement.`);
  return assertNoCopies(clientPath(client, 'work', id, `${id}.md`));
}

/** Lo que hay en `work/`: los requerimientos y, si Drive las dejó, copias de sus carpetas. Lo demás que haya ahí se ignora. */
function workEntries(client: string): { ids: string[]; copies: string[] } {
  const folder = clientPath(client, 'work');
  const names = subfolders(folder)
    .map((path) => basename(path))
    .sort();
  const ids = names.filter((name) => REQUIREMENT_ID.test(name));
  const copies = names
    .filter((name) => ids.some((id) => name.startsWith(id) && COPY_SUFFIX.test(name.slice(id.length))))
    .map((name) => join(folder, name));
  return { ids, copies };
}

export const listRequirementIds = (client: string): string[] => workEntries(client).ids;

/** Todas las copias en conflicto de la carpeta, para avisarlas sin esperar a que se use cada nota. */
export function findConflictCopies(): string[] {
  const notes = [
    join(notesRoot(), GLOSSARY_NOTE),
    ...listClients().flatMap((client) => Object.values(CLIENT_NOTES).map(([name]) => clientPath(client, name))),
  ];
  const requirements = listClients().flatMap((client) => {
    const { ids, copies } = workEntries(client);
    return [...copies, ...ids.flatMap((id) => copiesOf(clientPath(client, 'work', id, `${id}.md`)))];
  });
  return [...notes.flatMap(copiesOf), ...requirements];
}

export function reportsFolder(client: string): string {
  return adopt(clientPath(client, 'reports'), clientPath(client, 'work', 'informes'), { isFolder: true });
}

export const readNote = (file: string): string | null => readNoteIfExists(file);

/** Deja al día la fecha de «Última verificación» si la nota la tiene. */
function stamp(text: string): string {
  return text.replace(
    /(\|[ \t]*Última verificación[ \t]*\|[ \t]*\r?\n[ \t]*\|[ \t]*:?-+:?[ \t]*\|[ \t]*\r?\n[ \t]*\|[ \t]*)[^|\n]*?([ \t]*\|)/,
    `$1${localDay()}$2`
  );
}

/** Relee la nota dentro del turno, aplica el cambio y la guarda solo si cambió. */
export function updateNote(
  file: string,
  template: string,
  change: (text: string) => string,
  { isVerified = false } = {}
): void {
  withFileTurn('notes', () => {
    const current = readNoteIfExists(file);
    const next = change(current ?? template);
    // Revisar sin encontrar cambios también pone al día la fecha.
    if (next !== current || (isVerified && stamp(next) !== current)) writeTextAtomic(file, stamp(next));
  });
}

export const noteHeader = (title: string, intro: string) =>
  `# ${title}\n\n| Última verificación |\n|---|\n| ${localDay()} |\n\n${intro}\n`;
