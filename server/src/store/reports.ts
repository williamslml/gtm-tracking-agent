/** Informes y exportaciones, siempre `.md` y en `<Cliente>/reports/`: lo que abarca varios clientes se parte por cliente. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { reportsFolder } from './notes.js';
import { localDay } from './today.js';

export function reportPath(kind: string, client: string, propertyAlias?: string): string {
  const folder = reportsFolder(client);
  const label = (propertyAlias ?? 'todas')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\w-]+/g, '-')
    .toLowerCase();
  const base = `${kind}_${label}_${localDay()}`;
  // Un informe del mismo día no reemplaza al anterior.
  for (let i = 1; ; i++) {
    const file = join(folder, `${base}${i === 1 ? '' : `_${i}`}.md`);
    if (!existsSync(file)) return file;
  }
}
