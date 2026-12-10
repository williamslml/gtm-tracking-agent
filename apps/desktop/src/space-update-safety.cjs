const { COUNT_ACCOUNTS_SQL } = require('./space-meta.cjs');
const { ManifestError, planManifest, readReleaseManifest, syncManifest } = require('./space-manifest.cjs');
const { SpaceError, executeSql, isNoSuchTable, listSecretNames } = require('./space-project.cjs');

/**
 * Red de seguridad de la actualización de un espacio (se usa desde `space-update.cjs`):
 *
 * 1. Antes de migrar: marcador de D1 Time Travel (`wrangler d1 time-travel info`), que se
 *    guarda en `recovery.json` (`lastBackup`). Restaurar la base es una decisión de la
 *    persona: GTM Tracking Agent no restaura nada solo, porque borraría lo escrito después.
 * 2. Antes de publicar: versión del Worker que está sirviendo (`previousVersionId`), para
 *    poder volver a ella con «Volver a la versión anterior» si la nueva no responde.
 * 3. Manifiesto: crea solo los recursos y secretos nuevos que la versión declara y que
 *    faltan (`space-manifest.cjs`); lo existente no se lee ni se cambia.
 */

/** Instrucción para quien organiza: cómo volver la base al momento anterior a la actualización. */
const restoreCommand = (database, bookmark) => `npx wrangler d1 time-travel restore ${database} --bookmark=${bookmark}`;

/** Marcador actual de la base. Sin él no se migra: no habría a dónde volver. */
async function captureBackup(runWrangler, { cwd, accountId, database }) {
  const result = await runWrangler(['d1', 'time-travel', 'info', database, '--json'], { cwd, accountId, timeoutMs: 60000 });
  if (result.code !== 0) throw new SpaceError('backup_failed', result.stderr || result.stdout);
  let parsed = null;
  try { parsed = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))); } catch { /* Se informa abajo. */ }
  const bookmark = typeof parsed?.bookmark === 'string' && /^[A-Za-z0-9._-]{8,200}$/.test(parsed.bookmark) ? parsed.bookmark : null;
  if (!bookmark) throw new SpaceError('backup_failed', 'Cloudflare no devolvió el marcador de la base.');
  return { bookmark, at: new Date().toISOString() };
}

/** Versión del Worker que sirve hoy (la de mayor porcentaje del último despliegue), o `null` si no hay. */
async function currentVersionId(runWrangler, { cwd, accountId, workerName }) {
  const result = await runWrangler(['deployments', 'list', '--name', workerName, '--json'], { cwd, accountId, timeoutMs: 60000 });
  if (result.code !== 0) return null;
  let deployments = null;
  try { deployments = JSON.parse(result.stdout.slice(result.stdout.indexOf('['))); } catch { return null; }
  if (!Array.isArray(deployments) || deployments.length === 0) return null;
  const latest = [...deployments].sort((a, b) => String(a?.created_on).localeCompare(String(b?.created_on))).at(-1);
  const top = (Array.isArray(latest?.versions) ? latest.versions : []).reduce((best, item) =>
    (typeof item?.version_id === 'string' && (!best || item.percentage > best.percentage) ? item : best), null);
  return top && /^[a-f0-9-]{20,64}$/i.test(top.version_id) ? top.version_id : null;
}

async function rollbackWorker(runWrangler, { cwd, accountId, workerName, versionId }) {
  if (typeof versionId !== 'string' || !/^[a-f0-9-]{20,64}$/i.test(versionId)) throw new SpaceError('rollback_unavailable');
  const result = await runWrangler(['rollback', versionId, '--name', workerName, '--message', 'GTM Tracking Agent: volver a la versión anterior', '--yes'],
    { cwd, accountId, timeoutMs: 120000 });
  if (result.code !== 0) throw new SpaceError('rollback_failed', result.stderr || result.stdout);
}

/** ¿Tiene cuentas el espacio? Sin las tablas todavía, no. */
async function hasAccounts(runWrangler, context) {
  try {
    const row = (await executeSql(runWrangler, context, COUNT_ACCOUNTS_SQL))[0];
    return Number(row?.members ?? 0) + Number(row?.credentials ?? 0) > 0;
  } catch (error) {
    if (isNoSuchTable(error)) return false;
    throw error;
  }
}

/**
 * Prepara una actualización con el bloqueo ya tomado. Devuelve lo que hay que anotar en
 * `recovery.json` y los recursos del manifiesto (para volver a escribir `wrangler.toml`).
 * `pending`: cuántas migraciones se van a aplicar (con 0 no hace falta marcador).
 */
async function prepareUpdate({ runWrangler, repoRoot, staging, recovery, bundled, pending }) {
  const context = { cwd: staging, accountId: recovery.accountId, database: recovery.databaseName };
  const changes = {};
  if (pending > 0) {
    changes.lastBackup = { ...(await captureBackup(runWrangler, context)), beforeMigration: bundled.migrations.length - pending + 1, toVersion: bundled.workerVersion };
  }
  changes.previousVersionId = await currentVersionId(runWrangler, { ...context, workerName: recovery.workerName });
  changes.previousWorkerVersion = recovery.workerVersion ?? null;

  let manifest;
  try { manifest = readReleaseManifest(repoRoot); } catch (error) {
    throw new SpaceError(error instanceof ManifestError ? error.code : 'bundle_invalid');
  }
  const secretNames = await listSecretNames(runWrangler, { ...context, workerName: recovery.workerName });
  const accountsExist = await hasAccounts(runWrangler, context);
  try {
    const synced = await syncManifest({
      manifest, workerName: recovery.workerName, workerVersion: bundled.workerVersion, resources: recovery.resources ?? {},
      secretNames, accountsExist, runWrangler, cwd: staging, accountId: recovery.accountId,
    });
    changes.resources = synced.resources;
    changes.createdByUpdate = synced.created;
  } catch (error) {
    if (error instanceof ManifestError) throw new SpaceError(error.code);
    throw error;
  }
  return { changes, manifest };
}

module.exports = { captureBackup, currentVersionId, rollbackWorker, prepareUpdate, hasAccounts, restoreCommand, planManifest };
