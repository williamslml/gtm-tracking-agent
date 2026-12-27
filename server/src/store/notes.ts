/**
 * Carpeta de notas de la persona, normalmente en Google Drive:
 *
 *   GTM Tracking Agent/
 *     knowledge.md                     vocabulario común de eventos y parámetros
 *     <Cliente>/knowledge/containers.md sus contenedores, roles y GA4
 *     <Cliente>/knowledge/eventos.md    descripciones de sus eventos
 *     <Cliente>/knowledge/catalogo.md todos sus eventos publicados
 *     <Cliente>/knowledge/monitoreo.md  los eventos que se vigilan
 *     <Cliente>/work/informes/          auditorías, monitoreo y exportaciones
 *
 * Todo lo que se guarda aquí es `.md`. Se relee antes de cada escritura y solo se cambia la tabla que corresponde.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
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
