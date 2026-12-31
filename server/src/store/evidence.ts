/** Evidencia pesada (capturas y resultados completos) como archivos: el estado local solo guarda la ruta. */
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { dataPath } from '../lib/data-dir.js';
import { writeTextAtomic } from './atomic-file.js';

const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

const folder = () => dataPath('evidence');

export function saveJsonEvidence(name: string, value: unknown): string {
  const file = join(folder(), `${name.replace(/[^\w-]/g, '_')}.json`);
  writeTextAtomic(file, JSON.stringify(value, null, 2));
  return file;
}

/** Recibe la imagen como `data:` o base64. */
export function saveImageEvidence(image: string): string {
  const match = /^data:image\/(\w+);base64,(.+)$/s.exec(image);
  const file = join(folder(), `${randomUUID()}.${match?.[1] === 'jpeg' ? 'jpg' : (match?.[1] ?? 'png')}`);
  mkdirSync(folder(), { recursive: true });
  writeFileSync(file, Buffer.from(match?.[2] ?? image, 'base64'), { mode: 0o600 });
  return file;
}

export const evidenceFolder = () => {
  mkdirSync(folder(), { recursive: true });
  return folder();
};

export function pruneEvidence(now = Date.now()): void {
  for (const name of readdirSync(evidenceFolder())) {
    const file = join(folder(), name);
    const stats = statSync(file, { throwIfNoEntry: false });
    // Una carpeta no la creó el plugin.
    if (stats?.isFile() && now - stats.mtimeMs > KEEP_MS) rmSync(file, { force: true });
  }
}
