/**
 * Escritura de archivos sin dejarlos a medias, y un turno breve entre procesos:
 * dos sesiones de Claude abren cada una su servidor MCP sobre los mismos archivos.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';

const WAIT_MS = 10_000;
const STALE_MS = 15_000;
const pause = new Int32Array(new SharedArrayBuffer(4));
const heldHere = new Set<string>();

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** `run` debe ser breve y síncrono: mientras dura, las otras sesiones esperan. */
export function withFileTurn<T>(name: string, run: () => T): T {
  if (heldHere.has(name)) return run();
  const lock = dataPath('locks', `${name}.turn`);
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      // Windows responde EPERM mientras otro proceso borra la misma carpeta.
      if (codeOf(error) !== 'EEXIST' && codeOf(error) !== 'EPERM') throw error;
      const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > STALE_MS) rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > deadline)
        throw new AppError('BUSY', 'Otra sesión de Claude está guardando datos. Inténtalo nuevamente.');
      else Atomics.wait(pause, 0, 0, 15);
    }
  }
  heldHere.add(name);
  try {
    return run();
  } finally {
    heldHere.delete(name);
    rmSync(lock, { recursive: true, force: true });
  }
}

export function readTextIfExists(file: string): string | null {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Una nota que la persona pudo guardar con otro programa. Si no está en UTF-8 se detiene: leerla igual
 * cambiaría sus tildes por «�» y la siguiente escritura las perdería.
 */
export function readNoteIfExists(file: string): string | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.includes('\0')) return text;
  } catch {
    // Se explica abajo.
  }
  throw new AppError(
    'CONFIG_ERROR',
    `No se puede leer ${file} sin dañar sus tildes: no está guardada en UTF-8. No se cambió nada. Ábrela, elige «Guardar como» con la codificación UTF-8 e inténtalo nuevamente.`
  );
}

export function writeTextAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, file);
        return;
      } catch (error) {
        // Drive o el antivirus pueden tener el archivo abierto un instante.
        if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(codeOf(error) ?? '')) throw error;
        Atomics.wait(pause, 0, 0, 50);
      }
    }
  } finally {
    rmSync(temporary, { force: true });
  }
}
