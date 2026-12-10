const { cpSync, existsSync, readFileSync, rmSync, symlinkSync, unlinkSync, renameSync, writeFileSync, readdirSync, realpathSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { writeSdkAssets } = require('./sdk-assets.cjs');

/**
 * Piezas compartidas por la creación, la detección, la limpieza y la actualización
 * de espacios: copia del código desplegable, lectura de resultados de D1 y registro
 * de recuperación. Sin lógica de negocio.
 */

/** Errores con código estable y detalle ya filtrado (sin secretos). */
class SpaceError extends Error {
  constructor(code, detail) {
    super(code);
    this.name = 'SpaceError';
    this.code = code;
    this.detail = detail ? sanitize(detail) : undefined;
  }
}

function sanitize(message) {
  return String(message ?? '')
    .replace(/(Bearer\s+)[^\s]+/gi, '$1[oculto]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[oculto]')
    .trim().slice(0, 600);
}

/**
 * Copia solo lo que se despliega: sin dependencias, estado local, secretos ni pruebas.
 * `public/sdk/` tampoco: lo que sirve el Worker lo escribe `writeSdkAssets` desde un paquete
 * verificado, nunca lo que haya quedado de una construcción local (`npm run dev:cloudflare`).
 */
function deployableFile(source, base) {
  const parts = path.relative(base, source).split(path.sep);
  return !(parts[0] === 'public' && parts[1] === 'sdk') && parts.every((part) =>
    part !== 'node_modules' && part !== '.wrangler' && part !== 'testing' &&
    !part.startsWith('.dev.vars') && !part.startsWith('.env') && !part.endsWith('.test.ts'));
}

function readCompatibilityDate(repoRoot) {
  const date = readFileSync(path.join(repoRoot, 'apps', 'cloudflare', 'wrangler.toml'), 'utf8')
    .match(/^compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"\s*$/m)?.[1];
  if (!date) throw new SpaceError('bundle_invalid');
  return date;
}

/** Borra una carpeta de proyecto sin seguir el enlace a las dependencias. */
function removeProject(folder) {
  if (!folder || !existsSync(folder)) return;
  try { unlinkSync(path.join(folder, 'node_modules')); } catch { /* Puede no existir. */ }
  rmSync(folder, { recursive: true, force: true });
}

/**
 * Copia el código nuevo a `project` (que se reemplaza si existía), le agrega el SDK (`sdk`:
 * paquete de `sdk-assets.cjs`) y enlaza las dependencias.
 */
function copyProject({ repoRoot, project, sdk }) {
  const template = path.join(repoRoot, 'apps', 'cloudflare');
  removeProject(project);
  cpSync(template, project, { recursive: true, filter: (source) => deployableFile(source, template) });
  writeSdkAssets(project, sdk);
  symlinkSync(path.join(repoRoot, 'node_modules'), path.join(project, 'node_modules'), 'junction');
}

/** Resultados de `wrangler d1 execute --json`: una lista de `{ results, success }` por sentencia. */
function parseExecuteRows(stdout) {
  const start = stdout.indexOf('[');
  if (start === -1) return null;
  let parsed;
  try { parsed = JSON.parse(stdout.slice(start)); } catch { return null; }
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((entry) => (Array.isArray(entry) ? entry : [entry]))
    .flatMap((entry) => (entry && Array.isArray(entry.results) ? entry.results : []));
}

/** Ejecuta SQL en la base remota por su nombre. Lanza `cloudflare_failed` si Wrangler falla. */
async function executeSql(runWrangler, { cwd, accountId, database }, sql) {
  const result = await runWrangler(['d1', 'execute', database, '--remote', '--json', '--command', sql], { cwd, accountId, timeoutMs: 60000 });
  if (result.code !== 0) throw new SpaceError('cloudflare_failed', result.stderr || result.stdout);
  const rows = parseExecuteRows(result.stdout);
  if (!rows) throw new SpaceError('cloudflare_failed', 'Respuesta inesperada de D1.');
  return rows;
}

const isNoSuchTable = (error) => error instanceof SpaceError && /no such table/i.test(error.detail ?? '');

/** Bases D1 de la cuenta: `[{ uuid, name }]`. */
async function listDatabases(runWrangler, { cwd, accountId }) {
  const result = await runWrangler(['d1', 'list', '--json'], { cwd, accountId, timeoutMs: 60000 });
  if (result.code !== 0) throw new SpaceError('cloudflare_failed', result.stderr || result.stdout);
  const start = result.stdout.indexOf('[');
  let parsed = null;
  try { parsed = JSON.parse(result.stdout.slice(start)); } catch { /* Se informa abajo. */ }
  if (!Array.isArray(parsed)) throw new SpaceError('cloudflare_failed', 'Respuesta inesperada de D1.');
  return parsed.filter((item) => item && typeof item.name === 'string' && typeof item.uuid === 'string')
    .map((item) => ({ uuid: item.uuid, name: item.name }));
}

/** La sesión de Wrangler tiene la cuenta elegida. */
async function assertCloudflareAccount(runWrangler, { cwd, accountId }) {
  const identity = await runWrangler(['whoami', '--json'], { cwd, timeoutMs: 30000 });
  let accounts = null;
  for (const output of [identity.stdout, identity.stderr]) {
    try { accounts = JSON.parse(output.trim()).accounts; break; } catch { /* Probar la otra salida. */ }
  }
  if (!Array.isArray(accounts)) throw new SpaceError('cloudflare_not_connected');
  if (!accounts.some((account) => account?.id === accountId)) throw new SpaceError('cloudflare_account_unavailable');
}

/** Escritura atómica del registro de recuperación de una carpeta de espacio. */
function writeRecovery(folder, recovery) {
  const file = path.join(folder, 'recovery.json');
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(recovery, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
  }
}

const WORK_ID = /^[a-f0-9]{8}-[A-Za-z0-9]{6}$/;

/** Registros de creación de este equipo (`<spacesRoot>/<carpeta>/recovery.json`). */
function listRecoveries(spacesRoot) {
  let base;
  try { base = realpathSync(spacesRoot); } catch { return []; }
  const found = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !WORK_ID.test(entry.name)) continue;
    const folder = path.join(base, entry.name);
    try { found.push({ workId: entry.name, folder, recovery: JSON.parse(readFileSync(path.join(folder, 'recovery.json'), 'utf8')) }); } catch { /* Carpeta sin registro. */ }
  }
  return found;
}

/** Nombres (nunca valores) de los secretos de un Worker. */
async function listSecretNames(runWrangler, { cwd, accountId, workerName }) {
  const result = await runWrangler(['secret', 'list', '--name', workerName, '--format', 'json'], { cwd, accountId, timeoutMs: 60000 });
  if (result.code !== 0) throw new SpaceError('cloudflare_failed', result.stderr || result.stdout);
  let parsed = null;
  try { parsed = JSON.parse(result.stdout.slice(result.stdout.indexOf('['))); } catch { /* Se informa abajo. */ }
  if (!Array.isArray(parsed)) throw new SpaceError('cloudflare_failed', 'Respuesta inesperada de Cloudflare.');
  return parsed.map((item) => item?.name).filter((name) => typeof name === 'string');
}

module.exports = {
  listSecretNames, SpaceError, sanitize, deployableFile, readCompatibilityDate, removeProject, copyProject, parseExecuteRows, executeSql,
  isNoSuchTable, listDatabases, assertCloudflareAccount, writeRecovery, listRecoveries, WORK_ID,
};
