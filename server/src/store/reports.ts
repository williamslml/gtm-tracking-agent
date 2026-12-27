/** Informes y exportaciones, en `<Cliente>/reports/`. Lo que abarca varios clientes va en la raíz. Siempre `.md`. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getProperty } from '../gtm/client.js';
import { reportsFolder } from './notes.js';

export async function reportPath(kind: string, propertyAlias?: string): Promise<string> {
  const folder = reportsFolder(propertyAlias ? (await getProperty(propertyAlias)).client : undefined);
  const label = (propertyAlias ?? 'todas').normalize('NFD').replace(/[^\w-]+/g, '-').toLowerCase();
  const base = `${kind}_${label}_${new Date().toISOString().slice(0, 10)}`;
  // Un informe del mismo día no reemplaza al anterior.
  for (let i = 1; ; i++) {
    const file = join(folder, `${base}${i === 1 ? '' : `_${i}`}.md`);
    if (!existsSync(file)) return file;
  }
}
