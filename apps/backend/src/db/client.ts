/**
 * Conexión Drizzle + better-sqlite3. Ver DATABASE.md y TECH_STACK.md. Solo
 * se admite SQLite: `DATABASE_URL`, si se define, es la ruta del archivo.
 *
 * La ruta default (sin `DATABASE_URL`) vive en `apps/backend/data/`, anclada
 * al directorio del paquete (nunca al CWD). GTM Tracking Agent Desktop establece
 * `GTM_AGENT_DATA_DIR` para guardar la base en el perfil local del usuario de
 * Windows y mantenerla fuera de la carpeta de instalación.
 * `DATABASE_URL` (si se define) se usa tal cual; si es relativa, se resuelve
 * contra el CWD de quien levanta el proceso.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_DB_PATH = resolve(
  process.env.GTM_AGENT_DATA_DIR ?? resolve(PACKAGE_ROOT, 'data'),
  'data.sqlite'
);

// better-sqlite3 no crea directorios intermedios — asegurar el de la DB
// (fresh clone, default, etc.) antes de abrir el archivo.
const dbPath = process.env.DATABASE_URL ?? DEFAULT_DB_PATH;
mkdirSync(dirname(dbPath), { recursive: true });

const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');

export const db = drizzle(sqlite, { schema });

let closed = false;

/**
 * Cierra el handle de SQLite en el apagado ordenado del proceso
 * (`src/lib/graceful-shutdown.ts`). Con WAL activo, morir sin cerrar deja los
 * `-wal`/`-shm` sin checkpoint; cerrar acá los consolida. Idempotente: los
 * tests comparten el módulo, así que un segundo llamado no debe tirar (el
 * `close()` de better-sqlite3 sobre una conexión ya cerrada sí tiraría).
 */
export function closeDb(): void {
  if (closed) return;
  closed = true;
  sqlite.close();
}
