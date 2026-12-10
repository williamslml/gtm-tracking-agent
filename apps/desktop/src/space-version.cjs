const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');

/**
 * Versiones del servicio de un espacio (Worker + D1) frente a las que trae esta
 * instalación de GTM Tracking Agent. Lógica pura: no habla con Cloudflare ni con el espacio.
 *
 * Regla de compatibilidad (ver `docs/ARCHITECTURE.md`, «Actualización de espacios»):
 * - Cada versión del escritorio funciona con un Worker de su misma versión o de
 *   la anterior; cada Worker atiende al escritorio de su versión y de la anterior.
 * - Las migraciones de D1 son solo aditivas: el Worker anterior sigue funcionando
 *   con el esquema nuevo. Borrar o renombrar se hace en una versión posterior,
 *   cuando ningún Worker admitido usa lo que se quita.
 */

/** Un Worker sin `GET /v1/version` es anterior a este mecanismo: versión 1. */
const LEGACY_WORKER_VERSION = 1;
/** Cuántas versiones de diferencia se toleran en cada sentido. */
const COMPATIBILITY_WINDOW = 1;

const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

function positiveInteger(value) {
  return Number.isInteger(value) && value >= 1 && value <= 100000 ? value : null;
}

/** Número de una migración por su nombre (`0003_private_chats.sql` → 3). */
function migrationNumber(name) {
  const match = typeof name === 'string' ? /^(\d{4})_[a-z0-9_]+(?:\.sql)?$/.exec(name) : null;
  return match ? Number(match[1]) : null;
}

/** Versión del Worker y lista de migraciones que trae esta instalación. */
function readBundledRelease(repoRoot) {
  if (!repoRoot) throw new Error('No se encontró el código del servicio compartido.');
  const template = path.join(repoRoot, 'apps', 'cloudflare');
  let release;
  try { release = JSON.parse(readFileSync(path.join(template, 'src', 'release.json'), 'utf8')); } catch {
    throw new Error('No se encontró la versión del servicio compartido.');
  }
  const migrations = readdirSync(path.join(template, 'migrations')).filter((name) => MIGRATION_FILE.test(name)).sort();
  const workerVersion = positiveInteger(release?.workerVersion);
  const schemaVersion = positiveInteger(release?.schemaVersion);
  if (!workerVersion || !schemaVersion || migrationNumber(migrations.at(-1)) !== schemaVersion) {
    throw new Error('La versión del servicio compartido no es válida.');
  }
  return { workerVersion, schemaVersion, migrations };
}

/**
 * Compara el espacio con esta instalación.
 * - `current`: al día.
 * - `update_available`: el Worker está una versión atrás. Funciona; conviene actualizar.
 * - `update_required`: el Worker está más atrás, o su esquema no tiene las
 *   migraciones que necesita. GTM Tracking Agent no puede trabajar con él hasta actualizarlo.
 * - `app_update_available`: el espacio es una versión más nuevo que esta app. Funciona.
 * - `app_update_required`: el espacio es demasiado nuevo para esta app.
 */
function compareVersions({ bundled, remote }) {
  const local = positiveInteger(bundled?.workerVersion);
  if (!local) throw new Error('Versión local inválida.');
  const worker = positiveInteger(remote?.workerVersion) ?? LEGACY_WORKER_VERSION;
  if (worker > local) return worker - local > COMPATIBILITY_WINDOW ? 'app_update_required' : 'app_update_available';
  if (worker < local) return local - worker > COMPATIBILITY_WINDOW ? 'update_required' : 'update_available';
  // Misma versión: el esquema aplicado tiene que llegar al que el Worker necesita.
  const expected = positiveInteger(remote?.schemaVersion);
  const applied = remote?.appliedSchemaVersion;
  if (expected && Number.isInteger(applied) && applied < expected) return 'update_required';
  return 'current';
}

const UPDATABLE = new Set(['update_available', 'update_required']);
const BLOCKING = new Set(['update_required', 'app_update_required']);

/**
 * Migraciones pendientes, en orden. `applied` son los nombres de `d1_migrations`
 * (con o sin `.sql`, como los guarda Wrangler). Cada una corre una sola vez: lo
 * aplicado se omite. Falla si D1 tiene migraciones que esta app no conoce (el
 * espacio es más nuevo) o si lo aplicado no es el comienzo de la lista (falta
 * una intermedia): en ambos casos no se toca nada.
 */
function planMigrations(bundled, applied) {
  const known = [...bundled].sort((a, b) => migrationNumber(a) - migrationNumber(b));
  if (known.some((name) => migrationNumber(name) === null)) throw new Error('migration_name_invalid');
  const strip = (name) => String(name).replace(/\.sql$/, '');
  const done = new Set(applied.map(strip));
  if ([...done].some((name) => !known.some((file) => strip(file) === name))) {
    throw Object.assign(new Error('schema_ahead'), { code: 'schema_ahead' });
  }
  const firstPending = known.findIndex((file) => !done.has(strip(file)));
  const pending = firstPending === -1 ? [] : known.slice(firstPending);
  if (pending.some((file) => done.has(strip(file)))) {
    throw Object.assign(new Error('schema_gap'), { code: 'schema_gap' });
  }
  return { pending, applied: known.slice(0, firstPending === -1 ? known.length : firstPending) };
}

module.exports = {
  LEGACY_WORKER_VERSION, COMPATIBILITY_WINDOW, UPDATABLE, BLOCKING,
  migrationNumber, readBundledRelease, compareVersions, planMigrations,
};
