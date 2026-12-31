/**
 * Cerrojo con nombre entre sesiones de Claude, sobre un archivo. Se renueva mientras
 * se usa y se recupera solo si el proceso que lo tenía terminó o se colgó. Es
 * reentrante dentro de la misma operación.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { readTextIfExists, withFileTurn, writeTextAtomic } from '../store/atomic-file.js';
import { dataPath } from './data-dir.js';
import { AppError } from './errors.js';

const TTL_MS = 60_000;
const RENEW_MS = 15_000;
const POLL_MS = 150;
const DEFAULT_WAIT_MS = 120_000;

interface LockRecord {
  token: string;
  pid: number;
  expiresAt: number;
}

const held = new AsyncLocalStorage<ReadonlySet<string>>();

export interface LockOptions {
  waitMs?: number;
  signal?: AbortSignal;
  /** Qué decir si el cerrojo no se libera a tiempo. */
  busyMessage?: string;
}

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function read(file: string): LockRecord | null {
  try {
    return JSON.parse(readTextIfExists(file) ?? 'null') as LockRecord | null;
  } catch {
    return null;
  }
}

export async function withProcessLock<T>(name: string, run: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const current = held.getStore();
  if (current?.has(name)) return run();

  const file = dataPath('locks', `${createHash('sha256').update(name).digest('hex').slice(0, 24)}.json`);
  const token = randomUUID();
  const write = () =>
    writeTextAtomic(file, JSON.stringify({ token, pid: process.pid, expiresAt: Date.now() + TTL_MS }));
  const acquire = () =>
    withFileTurn('process-locks', () => {
      const owner = read(file);
      if (owner && owner.expiresAt > Date.now() && !processIsGone(owner.pid)) return false;
      write();
      return true;
    });

  const deadline = Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS);
  while (!acquire()) {
    options.signal?.throwIfAborted();
    if (Date.now() >= deadline) {
      throw new AppError(
        'BUSY',
        options.busyMessage ?? 'Otra operación sigue en curso. Espera a que termine e inténtalo nuevamente.'
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  const whileOwned = (action: () => void) => {
    try {
      withFileTurn('process-locks', () => {
        if (read(file)?.token === token) action();
      });
    } catch {
      // Si no se puede renovar o borrar, el cerrojo vence solo.
    }
  };
  const renewal = setInterval(() => whileOwned(write), RENEW_MS);
  renewal.unref();
  try {
    options.signal?.throwIfAborted();
    return await held.run(new Set([...(current ?? []), name]), run);
  } finally {
    clearInterval(renewal);
    whileOwned(() => rmSync(file, { force: true }));
  }
}

/** Los cerrojos de varias propiedades, siempre en el mismo orden para que dos sesiones no se bloqueen entre sí. */
export function withPropertyLocks<T>(
  propertyAliases: readonly string[],
  run: () => Promise<T>,
  options: LockOptions = {}
): Promise<T> {
  const [first, ...rest] = [...new Set(propertyAliases)].sort();
  if (first === undefined) return run();
  return withPropertyLock(first, () => withPropertyLocks(rest, run, options), options);
}

/** Un solo QA, sincronización o escritura a la vez por propiedad. */
export function withPropertyLock<T>(
  propertyAlias: string,
  run: () => Promise<T>,
  options: LockOptions = {}
): Promise<T> {
  return withProcessLock(`property:${propertyAlias}`, run, {
    busyMessage: `Otra sesión de Claude está trabajando en "${propertyAlias}". Espera a que termine e inténtalo nuevamente.`,
    ...options,
  });
}
