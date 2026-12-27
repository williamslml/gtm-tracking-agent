/**
 * Una versión de Tag Manager no cambia de contenido, y leerla completa cuesta
 * muchas consultas (Stape deja 2,5 s entre cada una). Se guarda por huella: si
 * Google informa otra, se vuelve a leer.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('stape');

export interface VersionCache {
  read(key: string, fingerprint: string): Promise<Record<string, unknown> | null>;
  write(key: string, fingerprint: string, version: Record<string, unknown>): Promise<void>;
}

type Entry = { fingerprint: string; version: Record<string, unknown> };

/** En memoria; con `persist`, también en disco para el próximo arranque. */
export function createVersionCache(persist: boolean): VersionCache {
  const memory = new Map<string, Entry>();
  const fileFor = (key: string): string | null =>
    persist
      ? dataPath('gtm-versions', `${createHash('sha256').update(key).digest('hex')}.json`)
      : null;

  return {
    async read(key, fingerprint) {
      let entry = memory.get(key);
      const file = fileFor(key);
      if (!entry && file) {
        try {
          entry = JSON.parse(await readFile(file, 'utf8')) as Entry;
          memory.set(key, entry);
        } catch {
          return null;
        }
      }
      // Copia: quien la recibe puede modificarla.
      return entry?.fingerprint === fingerprint ? structuredClone(entry.version) : null;
    },
    async write(key, fingerprint, version) {
      const entry = { fingerprint, version: structuredClone(version) };
      memory.set(key, entry);
      const file = fileFor(key);
      if (!file) return;
      try {
        const temporary = `${file}.${process.pid}.tmp`;
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(temporary, JSON.stringify(entry), { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, file);
      } catch (error) {
        log.warn({ error: (error as Error).name }, 'no se pudo guardar la versión leída');
      }
    },
  };
}
