/**
 * Escritura de archivos sin dejarlos a medias, y un turno breve entre procesos:
 * dos sesiones de Claude abren cada una su servidor MCP sobre los mismos archivos.
 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';

const WAIT_MS = 10_000;
const STALE_MS = 15_000;
const pause = new Int32Array(new SharedArrayBuffer(4));
const heldHere = new Set<string>();

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

const ageOf = (path: string) => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());

/** Con una marca dentro, quien soltó o retiró el turno por lentitud no puede borrar el de otro. */
function takeTurn(lock: string, mark: string): void {
  mkdirSync(lock);
  try {
    writeFileSync(join(lock, mark), '');
  } catch (error) {
    // Alguien lo retiró en ese instante: hay que pedirlo otra vez.
    if (codeOf(error) === 'ENOENT') throw Object.assign(new Error('El turno se retiró.'), { code: 'EEXIST' });
    rmSync(lock, { recursive: true, force: true });
    throw error;
  }
}

function releaseTurn(lock: string, mark: string): void {
  try {
    rmSync(join(lock, mark));
    rmdirSync(lock);
  } catch {
    // Ya es de otra sesión, o vence solo.
  }
}

/** Aparta un turno abandonado. Una sola sesión a la vez lo decide, y vuelve a mirar antes de apartarlo. */
function retireStaleTurn(lock: string): void {
  const guard = `${lock}.retiro`;
  try {
    mkdirSync(guard);
  } catch {
    if (ageOf(guard) > STALE_MS) rmSync(guard, { recursive: true, force: true });
    return;
  }
  try {
    if (ageOf(lock) <= STALE_MS) return;
    const retired = `${lock}.${randomUUID()}`;
    renameSync(lock, retired);
    rmSync(retired, { recursive: true, force: true });
  } catch {
    // Windows puede tenerlo abierto un instante: se intenta en la vuelta siguiente.
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/** `run` debe ser breve y síncrono: mientras dura, las otras sesiones esperan. */
export function withFileTurn<T>(name: string, run: () => T): T {
  if (heldHere.has(name)) return run();
  const lock = dataPath('locks', `${name}.turn`);
  mkdirSync(dirname(lock), { recursive: true });
  const mark = randomUUID();
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    try {
      takeTurn(lock, mark);
      break;
    } catch (error) {
      // Windows responde EPERM mientras otro proceso borra la misma carpeta.
      if (codeOf(error) !== 'EEXIST' && codeOf(error) !== 'EPERM') throw error;
      if (Date.now() > deadline) {
        if (codeOf(error) === 'EPERM' && !statSync(lock, { throwIfNoEntry: false }))
          throw new AppError(
            'CONFIG_ERROR',
            `No hay permiso para escribir en ${dirname(lock)}. Revisa los permisos de esa carpeta e inténtalo nuevamente.`,
            { cause: error }
          );
        throw new AppError('BUSY', 'Otra sesión de Claude está guardando datos. Inténtalo nuevamente.');
      }
      if (ageOf(lock) > STALE_MS) retireStaleTurn(lock);
      Atomics.wait(pause, 0, 0, 15);
    }
  }
  heldHere.add(name);
  try {
    return run();
  } finally {
    heldHere.delete(name);
    releaseTurn(lock, mark);
  }
}

/** Lo que la persona puede resolver, dicho con sus palabras. Lo demás sigue como error interno. */
function explained(file: string, action: 'leer' | 'guardar', error: unknown): unknown {
  const code = codeOf(error) ?? '';
  const reason = ['EPERM', 'EBUSY', 'EACCES'].includes(code)
    ? 'Puede estar abierto en otro programa o ser de solo lectura: ciérralo y revisa sus permisos.'
    : ['ENOSPC', 'EDQUOT'].includes(code)
      ? 'No queda espacio en el disco: libera espacio.'
      : code === 'EROFS'
        ? 'Esa unidad es de solo lectura: elige otra carpeta.'
        : null;
  if (!reason) return error;
  const kept = action === 'guardar' ? ' El archivo quedó como estaba.' : '';
  return new AppError('CONFIG_ERROR', `No se pudo ${action} ${file}.${kept} ${reason} Después, inténtalo nuevamente.`, {
    cause: error,
  });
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
    throw explained(file, 'leer', error);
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
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  try {
    mkdirSync(dirname(file), { recursive: true });
    const handle = openSync(temporary, 'w', 0o600);
    try {
      writeFileSync(handle, text, 'utf8');
      // Sin esto, un corte de luz puede dejar el archivo definitivo vacío.
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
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
  } catch (error) {
    throw explained(file, 'guardar', error);
  } finally {
    rmSync(temporary, { force: true });
  }
}
