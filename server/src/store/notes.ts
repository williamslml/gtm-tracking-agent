/**
 * Carpeta de notas de la persona, normalmente en Google Drive:
 *
 *   GTM Tracking Agent/
 *     glossary.md                vocabulario propio de eventos y parámetros (Knowledge)
 *     _reports/                  informes de varios clientes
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
 *
 * Todo lo que se guarda aquí es `.md`. Se relee antes de cada escritura y solo se cambia la tabla que corresponde.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import { readTextIfExists, withFileTurn, writeTextAtomic } from './atomic-file.js';
import { readState, updateState } from './state.js';

export const NOTES_FOLDER_NAME = 'GTM Tracking Agent';

/** Sin carpeta elegida, las notas quedan en la carpeta de datos del plugin. */
export function notesRoot(): string {
  const configured = readState().notesFolder;
  if (!configured) return dataPath('notas');
  // Si Drive está cerrado no se empieza de cero en otro lugar.
  if (!existsSync(configured)) {
    throw new AppError('CONFIG_ERROR', `No se encuentra la carpeta de notas: ${configured}. Abre Google Drive para computadoras o elige otra carpeta.`);
  }
  return configured;
}

/** Unidades de Google Drive visibles en este equipo. Solo mira, no crea nada. */
export function findDriveFolders(): string[] {
  const names = ['Mi unidad', 'My Drive'];
  const bases = process.platform === 'win32' ? [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`) : [];
  return [...bases, homedir()].flatMap((base) => names.map((name) => join(base, name))).filter((path) => existsSync(path));
}

export function setNotesFolder(folder: string): string {
  if (!isAbsolute(folder)) throw new AppError('VALIDATION_ERROR', 'Indica la ruta completa de la carpeta.');
  const root = resolve(folder);
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new AppError('VALIDATION_ERROR', `No existe la carpeta ${root}. Créala o elige otra.`);
  }
  updateState((state) => {
    state.notesFolder = root;
  });
  return root;
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** Un nombre de cliente es una sola carpeta: nunca una ruta. */
export function assertClientName(name: string): string {
  const clean = name.trim();
  const hasControl = [...clean].some((char) => char.charCodeAt(0) < 32);
  if (!clean || clean.length > 80 || /[<>:"/\\|?*]/.test(clean) || hasControl || /^[._]/.test(clean) || clean.endsWith('.') || RESERVED.test(clean)) {
    throw new AppError('VALIDATION_ERROR', `"${name}" no sirve como nombre de cliente. Usa letras, números y espacios.`);
  }
  return clean;
}

export function listClients(): string[] {
  const root = notesRoot();
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !/^[._]/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'es'));
}

export const clientPath = (client: string, ...parts: string[]) => join(notesRoot(), assertClientName(client), ...parts);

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
    throw new AppError('CONFIG_ERROR', `Hay dos notas para lo mismo: ${current} y ${previous}. Deja en la primera lo que vale y borra la segunda.`);
  }
  mkdirSync(dirname(current), { recursive: true });
  try {
    renameSync(previous, current);
  } catch (error) {
    // Otra sesión pudo renombrarla a la vez.
    if (!existsSync(current)) throw new AppError('CONFIG_ERROR', `No se pudo renombrar ${previous} a ${current}. Cierra el archivo si está abierto e inténtalo nuevamente.`, { cause: error });
  }
  removeIfEmpty(dirname(previous));
  return current;
}

export function clientNotePath(client: string, note: ClientNote): string {
  const [name, previous] = CLIENT_NOTES[note];
  const current = clientPath(client, name);
  return previous ? adopt(current, clientPath(client, ...previous.split('/'))) : current;
}

export const glossaryPath = (): string => adopt(join(notesRoot(), GLOSSARY_NOTE), join(notesRoot(), 'knowledge.md'));

/** Carpeta de informes de un cliente, o la común si no se indica ninguno. */
export function reportsFolder(client?: string): string {
  if (!client) return adopt(join(notesRoot(), '_reports'), join(notesRoot(), '_informes'), { isFolder: true });
  return adopt(clientPath(client, 'reports'), clientPath(client, 'work', 'informes'), { isFolder: true });
}

export const readNote = (file: string): string | null => readTextIfExists(file);

const today = () => new Date().toISOString().slice(0, 10);

/** Deja al día la fecha de «Última verificación» si la nota la tiene. */
function stamp(text: string): string {
  return text.replace(/(\| Última verificación \|\r?\n\|-+\|\r?\n\| )[^|\n]*( \|)/, `$1${today()}$2`);
}

/** Relee la nota dentro del turno, aplica el cambio y la guarda solo si cambió. */
export function updateNote(file: string, template: string, change: (text: string) => string, { isVerified = false } = {}): void {
  withFileTurn('notes', () => {
    const current = readTextIfExists(file);
    const next = change(current ?? template);
    // Revisar sin encontrar cambios también pone al día la fecha.
    if (next !== current || (isVerified && stamp(next) !== current)) writeTextAtomic(file, stamp(next));
  });
}

export const noteHeader = (title: string, intro: string) =>
  `# ${title}\n\n| Última verificación |\n|---|\n| ${today()} |\n\n${intro}\n`;
