import { Hono } from 'hono';
import type { Env } from '../env.js';
import release from '../release.json';

/**
 * Versión del código del Worker y del esquema de D1, para que el escritorio sepa
 * si el espacio necesita actualizarse (ver `apps/desktop/src/space-update.cjs`).
 *
 * - `workerVersion`: número de versión del código. Sube en cada versión que
 *   cambie el Worker o sus migraciones.
 * - `schemaVersion`: número de la última migración que este código necesita.
 * - `appliedSchemaVersion`: número de la última migración aplicada en D1 según
 *   `d1_migrations` (la tabla de Wrangler); `null` si no se puede leer.
 * - `compatibleFrom`: la versión más antigua del escritorio que este Worker sigue
 *   atendiendo (ventana de una versión).
 *
 * Exige un dispositivo registrado, como todo `/v1/*`. No devuelve secretos.
 */
export const versionRoutes = new Hono<Env>();

export const WORKER_VERSION: number = release.workerVersion;
export const SCHEMA_VERSION: number = release.schemaVersion;

/** Número inicial del nombre de una migración (`0003_private_chats` → 3). */
export function migrationNumber(name: string): number | null {
  const match = /^(\d{4})_[a-z0-9_]+(?:\.sql)?$/.exec(name);
  return match ? Number(match[1]) : null;
}

export async function appliedSchemaVersion(db: D1Database): Promise<number | null> {
  try {
    const { results } = await db.prepare('SELECT name FROM d1_migrations').all<{ name: string }>();
    const numbers = results.map((row) => migrationNumber(row.name)).filter((value): value is number => value !== null);
    return numbers.length ? Math.max(...numbers) : null;
  } catch {
    // Sin la tabla de Wrangler (por ejemplo, en desarrollo local sin migraciones aplicadas).
    return null;
  }
}

/** Ruta pública (mayor estable) bajo la que el Worker sirve el SDK como archivos estáticos. */
export const SDK_PUBLIC_PATH = '/sdk/v1';

export type SdkInstall = { version: string; source: 'bundled' | 'release'; installedAt: number; path: string };

/**
 * SDK que sirve este espacio, según lo que anotó el escritorio al publicar (`gtm_agent_sdk_install`,
 * migraciones `0008` y `0009`). `null` si todavía no se anotó o si la base no tiene la tabla (espacio anterior).
 */
export async function readSdkInstall(db: D1Database): Promise<SdkInstall | null> {
  const row = await db.prepare('SELECT version, source, installed_at AS installedAt FROM gtm_agent_sdk_install WHERE id = 1')
    .first<{ version: string; source: 'bundled' | 'release'; installedAt: number }>().catch(() => null);
  return row ? { version: row.version, source: row.source, installedAt: row.installedAt, path: `${SDK_PUBLIC_PATH}/tracking-sdk.js` } : null;
}

versionRoutes.get('/v1/version', async (context) => {
  const db = context.env.DB;
  const caller = context.get('caller');
  const [applied, owner, sdk] = await Promise.all([
    appliedSchemaVersion(db),
    db.prepare(`SELECT email, display_name AS displayName FROM members WHERE role = 'owner' AND status = 'active' LIMIT 1`)
      .first<{ email: string; displayName: string | null }>(),
    readSdkInstall(db),
  ]);
  return context.json({
    workerVersion: WORKER_VERSION,
    schemaVersion: SCHEMA_VERSION,
    appliedSchemaVersion: applied,
    compatibleFrom: Math.max(1, WORKER_VERSION - 1),
    role: caller.role,
    owner: owner ? { email: owner.email, displayName: owner.displayName } : null,
    sdk,
  });
});
