import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'drizzle-kit';

// Drizzle-kit y src/db/client.ts resuelven la misma ubicación para que las
// migraciones del usuario de escritorio apliquen a la base de su perfil.
const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = resolve(
  process.env.GTM_AGENT_DATA_DIR ?? resolve(PACKAGE_ROOT, 'data'),
  'data.sqlite'
);
mkdirSync(dirname(DEFAULT_DB_PATH), { recursive: true });

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'sqlite',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? DEFAULT_DB_PATH,
  },
});
