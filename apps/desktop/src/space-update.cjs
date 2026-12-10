const { spawn } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync,
} = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { normalizeWorkerOrigin } = require('./space-url.cjs');
const { BLOCKING, UPDATABLE, compareVersions, planMigrations, readBundledRelease } = require('./space-version.cjs');
const { readReleaseManifest, renderWranglerConfig } = require('./space-manifest.cjs');
// Copia del proyecto, lectura de `d1 execute` y limpieza: compartidas con la creación.
const { SpaceError, deployableFile, parseExecuteRows, readCompatibilityDate, removeProject } = require('./space-project.cjs');
const safety = require('./space-update-safety.cjs');
const { backfillMetaSql, ownerEmailHash, readMetaRow } = require('./space-meta.cjs');
const { LEGACY_SDK_TABLE, SDK_TABLE, compareSemver, loadBundledSdk, manifestHash, recordSdkInstallSql, verifyServedSdk, writeSdkAssets } = require('./sdk-assets.cjs');

/**
 * Actualización del servicio de un espacio (Worker + D1) desde el computador de
 * quien lo organiza. Usa la sesión de Wrangler de este equipo, igual que la
 * creación (`scripts/provision-space.cjs`). Para saber qué Worker y qué base
 * actualizar usa el registro que esa creación dejó en
 * `%LOCALAPPDATA%\GTM Tracking Agent\spaces\<carpeta>\recovery.json` o, en otro computador,
 * la ubicación que guarda el propio espacio (`GET /v1/space/location`, solo
 * quien organiza; `0006_space_location.sql`). Esa ubicación no es secreta ni
 * alcanza sola: la sesión de Wrangler de este equipo tiene que tener acceso a
 * esa cuenta de Cloudflare (se comprueba con `wrangler whoami`).
 *
 * Orden y garantías:
 * 1. Bloqueo en D1 (`gtm_agent_update_lock`, una fila con vencimiento) para que dos
 *    computadores no actualicen el mismo espacio a la vez.
 * 2. Migraciones pendientes con `wrangler d1 migrations apply`: Wrangler registra
 *    cada una en `d1_migrations` dentro de la misma consulta, así que cada una corre
 *    una sola vez y en orden de nombre. Antes y después se comprueba la lista.
 * 3. Solo si todas quedaron aplicadas se publica el Worker nuevo con
 *    `wrangler deploy`, con el mismo nombre y la misma base. Publicar no toca los
 *    secretos (`PASSWORD_PEPPER` y otros): se conservan y nunca se leen ni se regeneran.
 *
 * El Worker de cada espacio sirve el SDK de tracking como archivos estáticos (`public/sdk/v1/`),
 * así que cada publicación lleva el SDK que corresponde: el de esta versión de la app o, si
 * es más nuevo, el último lanzamiento firmado ya verificado (`sdk-update.cjs`, `sdkSource`).
 * Nunca se publica un SDK más viejo que el que el espacio ya sirve. Con `options.sdk` el
 * mismo recorrido publica solo una versión nueva del SDK (con el Worker y el esquema ya al día).
 * Tras publicar se comprueba que el espacio sirve ese SDK y recién ahí se anota su versión en D1.
 *
 * Si una migración falla, el Worker anterior sigue publicado (las migraciones son
 * aditivas) y se puede reintentar. Para volver atrás los datos: D1 Time Travel.
 */

const LOCK_SECONDS = 30 * 60;
const HOLDER = /^[a-f0-9]{32}$/;
// `relay-` es el prefijo de los espacios creados con el nombre anterior.
const RESOURCE = /^(?:gtm-agent|relay)-[a-z0-9-]{1,40}$/;
const DATABASE_ID = /^[a-f0-9-]{20,64}$/i;
const CLOUDFLARE_ACCOUNT = /^[a-f0-9]{32}$/i;
const READY = new Set(['ready', 'setup_cleanup_pending']);
const VERIFY_DELAYS_MS = [0, 3000, 6000, 10000, 15000];
const OUTPUT_LIMIT = 1024 * 1024;
/** Cuánto vale el último estado de versión de un espacio para bloquear operaciones sin volver a preguntar. */
const GATE_TTL_MS = 5 * 60_000;
/** Estado del actualizador en un espacio sin registro de creación en este equipo. */
const UPDATE_STATE_FILE = 'update-state.json';
/** Código que reciben las operaciones de un espacio que no se puede usar hasta actualizar. */
const GATE_ERROR = Object.freeze({ update_required: 'space_update_required', app_update_required: 'app_update_required' });

function sanitize(message) {
  return String(message ?? '')
    .replace(/(Bearer\s+)[^\s]+/gi, '$1[oculto]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[oculto]')
    .trim().slice(0, 600);
}

/**
 * Node con el que corre Wrangler. En Electron `process.execPath` es la app y Wrangler no
 * funciona con ella como Node: se usa el Node del equipo, igual que `cloudflare-session.cjs`.
 */
const NODE_BINARY = process.versions.electron ? 'node' : process.execPath;

/** Wrangler con la sesión de este equipo. No recibe secretos por argumentos ni por entrada. */
function createWranglerRunner({ repoRoot }) {
  return function runWrangler(args, { cwd, accountId, timeoutMs = 180000, input } = {}) {
    const script = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    return new Promise((resolve, reject) => {
      const env = { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false', ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}) };
      const child = spawn(NODE_BINARY, [script, ...args], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); if (stdout.length > OUTPUT_LIMIT) child.kill(); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); if (stderr.length > OUTPUT_LIMIT) child.kill(); });
      const timer = setTimeout(() => { child.kill(); reject(new Error('Cloudflare tardó demasiado en responder.')); }, timeoutMs);
      child.once('error', () => { clearTimeout(timer); reject(new Error('No se pudo iniciar la conexión con Cloudflare.')); });
      child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      child.stdin.end(input ?? '');
    });
  };
}

/** Preferencias por cuenta y espacio: modo automático y último fallo. */
function createUpdateSettings({ dataDirectory }) {
  const file = path.join(dataDirectory, 'space-updates.json');
  const keyOf = (accountId, spaceKey) => `${accountId}:${spaceKey}`;
  function readAll() {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  function writeAll(value) {
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }
  function get(accountId, spaceKey) {
    const entry = readAll()[keyOf(accountId, spaceKey)] ?? {};
    return {
      auto: entry.auto === true,
      lastFailure: entry.lastFailure && typeof entry.lastFailure.error === 'string' ? entry.lastFailure : null,
    };
  }
  function update(accountId, spaceKey, changes) {
    const all = readAll();
    all[keyOf(accountId, spaceKey)] = { ...get(accountId, spaceKey), ...changes };
    writeAll(all);
    return get(accountId, spaceKey);
  }
  return Object.freeze({ get, update });
}

/**
 * Busca el registro de creación del espacio en este equipo. Sin él (por ejemplo,
 * quien organiza abrió GTM Tracking Agent en otro computador) no se sabe qué Worker y qué base
 * actualizar, y no se adivina.
 */
function findLocalRecord(spacesRoot, workerUrl) {
  let origin;
  try { origin = normalizeWorkerOrigin(workerUrl); } catch { return null; }
  let base;
  try { base = realpathSync(spacesRoot); } catch { return null; }
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{8}-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
    const folder = path.join(base, entry.name);
    let recovery;
    try { recovery = JSON.parse(readFileSync(path.join(folder, 'recovery.json'), 'utf8')); } catch { continue; }
    let recordOrigin;
    try { recordOrigin = normalizeWorkerOrigin(recovery?.workerUrl); } catch { continue; }
    if (recordOrigin !== origin || !READY.has(recovery.status)) continue;
    if (typeof recovery.accountId !== 'string' || !CLOUDFLARE_ACCOUNT.test(recovery.accountId) ||
        typeof recovery.workerName !== 'string' || !RESOURCE.test(recovery.workerName) ||
        typeof recovery.databaseName !== 'string' || !RESOURCE.test(recovery.databaseName) ||
        typeof recovery.databaseId !== 'string' || !DATABASE_ID.test(recovery.databaseId)) continue;
    return { folder, recovery };
  }
  return null;
}

/** `wrangler.toml` desde el manifiesto de la versión (`space-manifest.cjs`); `lenient` omite lo que aún no se creó. */
function wranglerConfig(recovery, compatibilityDate, manifest, lenient = false) {
  return renderWranglerConfig({
    workerName: recovery.workerName, databaseName: recovery.databaseName, databaseId: recovery.databaseId,
    compatibilityDate, manifest, resources: recovery.resources ?? {}, lenient,
  });
}

/**
 * Ubicación guardada en el espacio, con la misma forma que el registro local.
 * `null` si no hay, si no es válida o si el Worker es anterior a la ruta.
 */
async function readSpaceLocation(client, accountId, space) {
  let result;
  try { result = await client.request({ accountId, origin: space.workerUrl, method: 'GET', path: '/v1/space/location' }); } catch { return null; }
  const location = result?.ok ? result.data?.location : null;
  if (!location || typeof location !== 'object') return null;
  const { cloudflareAccountId, workerName, databaseName, databaseId } = location;
  if (typeof cloudflareAccountId !== 'string' || !CLOUDFLARE_ACCOUNT.test(cloudflareAccountId) ||
      typeof workerName !== 'string' || !RESOURCE.test(workerName) ||
      typeof databaseName !== 'string' || !RESOURCE.test(databaseName) ||
      typeof databaseId !== 'string' || !DATABASE_ID.test(databaseId)) return null;
  return { accountId: cloudflareAccountId, workerName, databaseName, databaseId, workerUrl: space.workerUrl, status: 'ready' };
}

/**
 * Guarda en el espacio dónde vive (solo datos que lo ubican, nunca secretos),
 * para poder actualizarlo desde otro computador. Si el Worker todavía no tiene
 * la ruta o falla, no pasa nada: se vuelve a intentar en la próxima actualización.
 */
async function publishSpaceLocation(client, accountId, workerUrl, recovery) {
  try {
    const result = await client.request({
      accountId, origin: workerUrl, method: 'PUT', path: '/v1/space/location',
      body: {
        cloudflareAccountId: recovery.accountId, workerName: recovery.workerName,
        databaseName: recovery.databaseName, databaseId: recovery.databaseId,
      },
    });
    return result?.ok === true;
  } catch {
    return false;
  }
}

class UpdateError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail ? sanitize(detail) : undefined;
  }
}

function createSpaceUpdater({
  repoRoot, spacesRoot, dataDirectory, client, directory,
  runWrangler = createWranglerRunner({ repoRoot }), settings = createUpdateSettings({ dataDirectory }),
  verifyDelays = VERIFY_DELAYS_MS, randomHolder = () => randomBytes(16).toString('hex'), now = () => Date.now(),
  // Salud tras publicar (`GET /gtm-agent-space`): `(workerUrl, workerVersion) => Promise<boolean>`. Sin ella solo se comprueba `/v1/version`.
  healthCheck = null,
  // De dónde sale el SDK que se publica junto con el Worker: `loadCached()` devuelve el último lanzamiento firmado
  // ya verificado (o `null`). Sin él se usa solo el SDK que trae la app.
  sdkSource = { loadCached: () => null },
  // `({ workerUrl, bundle }) => Promise<boolean>`: el Worker publicado sirve ese SDK. Las pruebas la reemplazan (sin red).
  verifySdk = ({ workerUrl, bundle }) => verifyServedSdk({ workerUrl, bundle }),
}) {
  const running = new Set();
  /** Último estado conocido por cuenta y espacio, para `gate`. */
  const known = new Map();

  function spaceFor(accountId, key) {
    const space = typeof key === 'string' ? directory.find(accountId, key) : null;
    if (!space) throw new Error('El espacio ya no está en este equipo.');
    return space;
  }

  async function readRemote(accountId, space) {
    const result = await client.request({ accountId, origin: space.workerUrl, method: 'GET', path: '/v1/version' });
    if (result.ok) {
      const data = result.data ?? {};
      return {
        workerVersion: data.workerVersion, schemaVersion: data.schemaVersion, appliedSchemaVersion: data.appliedSchemaVersion,
        role: data.role === 'owner' || data.role === 'member' ? data.role : null,
        sdk: data.sdk && typeof data.sdk.version === 'string' ? { version: data.sdk.version.slice(0, 20), source: data.sdk.source === 'release' ? 'release' : 'bundled' } : null,
        owner: data.owner && typeof data.owner.email === 'string'
          ? { email: data.owner.email.slice(0, 254), displayName: typeof data.owner.displayName === 'string' ? data.owner.displayName.slice(0, 100) : null }
          : null,
      };
    }
    // Un Worker anterior a este mecanismo no tiene la ruta.
    if (result.status === 404 && result.error === 'not_found') return { workerVersion: null, role: null, owner: null, legacy: true };
    throw new UpdateError(result.error ?? 'request_failed');
  }

  /**
   * Registro para actualizar: el local de la creación o, si este computador no
   * lo tiene, la ubicación que guarda el espacio. La carpeta de trabajo de este
   * último caso vive en los datos de la app, una por espacio.
   */
  async function findRecord(accountId, space) {
    const local = findLocalRecord(spacesRoot, space.workerUrl);
    if (local) return { ...local, source: 'local' };
    const location = await readSpaceLocation(client, accountId, space);
    if (!location) return null;
    const folder = path.join(dataDirectory, 'space-workers', createHash('sha256').update(normalizeWorkerOrigin(space.workerUrl)).digest('hex').slice(0, 16));
    mkdirSync(folder, { recursive: true });
    // Lo que el actualizador anotó en este equipo (respaldo, versión anterior del
    // Worker para volver atrás). Nunca se llama `recovery.json`: no es un registro de
    // creación. La ubicación del espacio siempre gana.
    let saved = {};
    try { saved = JSON.parse(readFileSync(path.join(folder, UPDATE_STATE_FILE), 'utf8')) ?? {}; } catch { /* Primera vez. */ }
    return { folder, recovery: { ...saved, ...location }, source: 'space' };
  }

  /** Quién organiza, para que el resto sepa a quién pedirle la actualización. */
  async function ownerFromMembers(accountId, space) {
    const result = await client.request({ accountId, origin: space.workerUrl, method: 'GET', path: '/v1/members' });
    const owner = result.ok && Array.isArray(result.data?.members) ? result.data.members.find((item) => item?.role === 'owner') : null;
    return owner && typeof owner.email === 'string'
      ? { email: owner.email.slice(0, 254), displayName: typeof owner.displayName === 'string' ? owner.displayName.slice(0, 100) : null }
      : null;
  }

  async function check(accountId, key) {
    const space = spaceFor(accountId, key);
    const bundled = readBundledRelease(repoRoot);
    let remote;
    try { remote = await readRemote(accountId, space); } catch (error) {
      return { ok: false, error: error instanceof UpdateError ? error.code : 'request_failed' };
    }
    const state = compareVersions({ bundled, remote });
    known.set(`${accountId}:${space.key}`, { state, at: now() });
    const role = remote.role ?? space.role;
    const owner = remote.owner ?? (role === 'owner' ? null : await ownerFromMembers(accountId, space));
    const updatable = UPDATABLE.has(state);
    // La ubicación guardada en el espacio solo se pide si hace falta actualizar.
    const record = role === 'owner' && updatable ? await findRecord(accountId, space) : null;
    const preferences = settings.get(accountId, space.key);
    return {
      ok: true,
      state,
      blocking: BLOCKING.has(state),
      workerVersion: Number.isInteger(remote.workerVersion) ? remote.workerVersion : 1,
      bundledVersion: bundled.workerVersion,
      sdkVersion: remote.sdk?.version ?? null,
      role,
      owner,
      canUpdate: updatable && role === 'owner' && record !== null,
      // Por qué este equipo no puede actualizar, si hace falta hacerlo.
      reason: !updatable ? null : role !== 'owner' ? 'owner_must_update' : record ? null : 'not_on_this_computer',
      auto: preferences.auto,
      lastFailure: preferences.lastFailure,
      rollbackAvailable: !!record?.recovery.pendingRollback,
    };
  }

  async function execute(sql, { cwd, recovery }) {
    const result = await runWrangler(['d1', 'execute', recovery.databaseName, '--remote', '--json', '--command', sql],
      { cwd, accountId: recovery.accountId, timeoutMs: 60000 });
    if (result.code !== 0) throw new UpdateError('cloudflare_failed', `${result.stdout}\n${result.stderr}`.replace(/\s+/g, ' ').trim());
    const rows = parseExecuteRows(result.stdout);
    if (!rows) throw new UpdateError('cloudflare_failed', 'Respuesta inesperada de D1.');
    return rows;
  }

  /** Toma el bloqueo si está libre o vencido. El reloj es el de D1, no el de este equipo. */
  async function acquireLock(holder, context) {
    if (!HOLDER.test(holder)) throw new Error('Identificador de bloqueo inválido.');
    const rows = await execute([
      'CREATE TABLE IF NOT EXISTS gtm_agent_update_lock (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
      `INSERT INTO gtm_agent_update_lock (id, holder, acquired_at, expires_at) VALUES (1, '${holder}', unixepoch(), unixepoch() + ${LOCK_SECONDS}) ` +
        'ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at ' +
        'WHERE gtm_agent_update_lock.expires_at < unixepoch()',
      'SELECT holder FROM gtm_agent_update_lock WHERE id = 1',
    ].join('; '), context);
    return rows.some((row) => row?.holder === holder);
  }

  async function releaseLock(holder, context) {
    await execute(`DELETE FROM gtm_agent_update_lock WHERE id = 1 AND holder = '${holder}'`, context);
  }

  async function listApplied(context) {
    try {
      const rows = await execute('SELECT name FROM d1_migrations ORDER BY id', context);
      return rows.map((row) => row?.name).filter((name) => typeof name === 'string');
    } catch (error) {
      if (error instanceof UpdateError && /no such table/i.test(error.detail ?? '')) return [];
      throw error;
    }
  }

  /** Copia del código nuevo en una carpeta aparte: la del espacio no cambia hasta que todo sale bien. */
  function prepareProject(record, sdk) {
    const template = path.join(repoRoot, 'apps', 'cloudflare');
    const compatibilityDate = readFileSync(path.join(template, 'wrangler.toml'), 'utf8')
      .match(/^compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"\s*$/m)?.[1];
    if (!compatibilityDate) throw new UpdateError('bundle_invalid');
    const staging = path.join(record.folder, `worker-next-${randomBytes(4).toString('hex')}`);
    cpSync(template, staging, { recursive: true, filter: (source) => deployableFile(source, template) });
    writeFileSync(path.join(staging, 'wrangler.toml'), wranglerConfig(record.recovery, compatibilityDate, readReleaseManifest(repoRoot), true), 'utf8');
    writeSdkAssets(staging, sdk);
    symlinkSync(path.join(repoRoot, 'node_modules'), path.join(staging, 'node_modules'), 'junction');
    return staging;
  }

  function recordRecovery(record, changes) {
    const file = path.join(record.folder, record.source === 'space' ? UPDATE_STATE_FILE : 'recovery.json');
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ ...record.recovery, ...changes }, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, file);
      Object.assign(record.recovery, changes);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }

  async function verify(accountId, space, expected) {
    for (const wait of verifyDelays) {
      if (wait) await delay(wait);
      try {
        const remote = await readRemote(accountId, space);
        if (remote.workerVersion === expected) return true;
      } catch { /* Puede tardar en propagarse. */ }
    }
    return false;
  }

  /**
   * SDK que se publica con este despliegue: el de esta app, salvo que el espacio ya sirva uno más
   * nuevo (lo instaló «Actualizar SDK»). En ese caso se vuelve a publicar ese mismo lanzamiento
   * firmado, ya verificado en este equipo, para no bajarlo de versión; sin él, no se publica
   * nada. Una actualización del Worker nunca sube el SDK a un lanzamiento que nadie aprobó.
   */
  function pickSdk(installedVersion) {
    const bundledSdk = loadBundledSdk(repoRoot);
    if (!installedVersion || compareSemver(installedVersion, bundledSdk.version) !== 1) return bundledSdk;
    let cached = null;
    try { cached = sdkSource.loadCached(); } catch { /* Un lanzamiento descargado ilegible se ignora. */ }
    if (cached && compareSemver(cached.version, installedVersion) !== -1) return cached;
    throw new UpdateError('sdk_newer_than_local');
  }

  /** Lo que el espacio tenía anotado como SDK antes de publicar (para volver a anotarlo si se revierte). */
  async function readSdkRecord(context) {
    try {
      const row = (await execute(`SELECT version, source, manifest_sha256 AS manifestSha256 FROM ${SDK_TABLE} WHERE id = 1`, context))[0];
      return row ? { version: row.version, source: row.source, manifestSha256: row.manifestSha256 } : null;
    } catch (error) {
      if (!(error instanceof UpdateError && /no such table/i.test(error.detail ?? ''))) throw error;
    }
    // Espacio sin actualizar a la versión 6: la tabla tiene el nombre anterior del producto.
    try {
      const row = (await execute(`SELECT version, source, manifest_sha256 AS manifestSha256 FROM ${LEGACY_SDK_TABLE} WHERE id = 1`, context))[0];
      return row ? { version: row.version, source: row.source, manifestSha256: row.manifestSha256 } : null;
    } catch (error) {
      if (error instanceof UpdateError && /no such table/i.test(error.detail ?? '')) return null;
      throw error;
    }
  }

  /** El espacio sirve el SDK publicado y, solo entonces, se anota su versión en D1. */
  async function confirmSdk({ space, sdk, context }) {
    if (!(await verifySdk({ workerUrl: space.workerUrl, bundle: sdk }))) return false;
    await execute(recordSdkInstallSql({ version: sdk.version, source: sdk.source, manifestSha256: manifestHash(sdk) }), context);
    return true;
  }

  /**
   * Escribe la marca (`gtm_agent_space_meta`) si el espacio todavía no la tiene. Es
   * secundaria a la actualización: si algo no cuadra (nombre de recursos de otra
   * época, sin la tabla) no se escribe y la actualización sigue.
   */
  async function backfillMeta({ context, space, recovery, bundled, ownerEmail }) {
    if (bundled.schemaVersion < 7) return false;
    let row;
    try { row = await readMetaRow((sql) => execute(sql, context)); } catch { return false; }
    if (row) return false;
    const spaceId = randomUUID();
    let sql;
    try {
      sql = backfillMetaSql({
        spaceId, ownerHash: ownerEmailHash(spaceId, ownerEmail), name: space.name ?? recovery.spaceName ?? recovery.workerName,
        workerName: recovery.workerName, workerUrl: normalizeWorkerOrigin(space.workerUrl),
        workerVersion: bundled.workerVersion, schemaVersion: bundled.schemaVersion,
      });
    } catch {
      return false;
    }
    await execute(sql, context);
    return true;
  }

  async function update(accountId, key, { ownerEmail, sdk: requestedSdk = null } = {}) {
    const space = spaceFor(accountId, key);
    const lockKey = `${accountId}:${space.key}`;
    if (running.has(lockKey)) return { ok: false, error: 'update_in_progress' };
    running.add(lockKey);
    let staging = null;
    let bundledVersion = null;
    try {
      const status = await check(accountId, key);
      if (!status.ok) return status;
      bundledVersion = status.bundledVersion;
      // Publicar solo el SDK exige el Worker y el esquema al día: el código que se sube es el que ya corre.
      if (requestedSdk) {
        if (status.role !== 'owner') return { ok: false, error: 'owner_required' };
        if (status.state !== 'current') return { ok: false, error: 'space_not_current' };
        if (status.sdkVersion && compareSemver(requestedSdk.version, status.sdkVersion) !== 1) return { ok: false, error: 'sdk_not_newer' };
      } else if (!UPDATABLE.has(status.state)) return { ok: true, updated: false, state: status.state };
      if (status.role !== 'owner') return { ok: false, error: 'owner_required' };
      const record = await findRecord(accountId, space);
      if (!record) return { ok: false, error: 'not_on_this_computer' };
      const { recovery } = record;

      const identity = await runWrangler(['whoami', '--json'], { cwd: record.folder, timeoutMs: 30000 });
      let accounts = null;
      try { accounts = JSON.parse(identity.stdout.trim()).accounts; } catch { /* Se informa abajo. */ }
      if (!Array.isArray(accounts)) throw new UpdateError('cloudflare_not_connected');
      if (!accounts.some((account) => account?.id === recovery.accountId)) throw new UpdateError('cloudflare_account_unavailable');

      const bundled = readBundledRelease(repoRoot);
      const sdk = requestedSdk ?? pickSdk(status.sdkVersion);
      staging = prepareProject(record, sdk);
      const context = { cwd: staging, recovery };
      const holder = randomHolder();
      if (!(await acquireLock(holder, context))) throw new UpdateError('update_locked');
      let migrationsApplied = 0;
      try {
        let plan;
        try { plan = planMigrations(bundled.migrations, await listApplied(context)); } catch (error) {
          if (error.code === 'schema_ahead') throw new UpdateError('app_update_required');
          if (error.code === 'schema_gap') throw new UpdateError('migration_failed', 'Falta una migración intermedia.');
          throw error;
        }
        // Red de seguridad: marcador de D1, versión actual del Worker y lo nuevo que declara el manifiesto.
        const prepared = await safety.prepareUpdate({ runWrangler, repoRoot, staging, recovery, bundled, pending: plan.pending.length });
        Object.assign(recovery, prepared.changes, { previousSdk: await readSdkRecord(context) });
        recordRecovery(record, {});
        writeFileSync(path.join(staging, 'wrangler.toml'), wranglerConfig(recovery, readCompatibilityDate(repoRoot), prepared.manifest), 'utf8');
        if (plan.pending.length) {
          const applied = await runWrangler(['d1', 'migrations', 'apply', recovery.databaseName, '--remote', '--force'],
            { cwd: staging, accountId: recovery.accountId, timeoutMs: 10 * 60_000 });
          if (applied.code !== 0) throw new UpdateError('migration_failed', applied.stderr || applied.stdout);
          // Wrangler puede terminar sin error y no aplicar nada: se comprueba en D1.
          const after = planMigrations(bundled.migrations, await listApplied(context));
          if (after.pending.length) throw new UpdateError('migration_failed', `Quedó pendiente ${after.pending[0]}.`);
          migrationsApplied = plan.pending.length;
        }
        // Un espacio creado antes de `0007_space_meta` no tiene marca: se escribe ahora,
        // con el correo de la sesión de quien organiza (solo su hash).
        if (ownerEmail) await backfillMeta({ context, space, recovery, bundled, ownerEmail });
        // Solo con el esquema completo se publica el código nuevo.
        const deployed = await runWrangler(['deploy'], { cwd: staging, accountId: recovery.accountId, timeoutMs: 5 * 60_000 });
        if (deployed.code !== 0) throw new UpdateError('deploy_failed', deployed.stderr || deployed.stdout);
      } finally {
        await releaseLock(holder, context).catch(() => undefined);
      }

      // La carpeta del espacio pasa a tener el código publicado.
      const current = path.join(record.folder, 'worker');
      const previous = `${current}-old-${randomBytes(4).toString('hex')}`;
      if (existsSync(current)) renameSync(current, previous);
      renameSync(staging, current);
      staging = null;
      removeProject(previous);
      recordRecovery(record, { workerVersion: bundled.workerVersion, schemaVersion: bundled.schemaVersion, updatedAt: new Date().toISOString() });
      // Con el esquema al día, el espacio guarda dónde vive (espacios creados antes de 0006).
      await publishSpaceLocation(client, accountId, space.workerUrl, recovery);

      const answered = await verify(accountId, space, bundled.workerVersion);
      const healthy = answered && (!healthCheck || await healthCheck(space.workerUrl, bundled.workerVersion).catch(() => false));
      const sdkServed = healthy && await confirmSdk({ space, sdk, context: { cwd: path.join(record.folder, 'worker'), recovery } }).catch(() => false);
      const verified = healthy && sdkServed;
      // Si el servicio nuevo no responde bien, queda anotado cómo volver al anterior (`rollback`).
      const rollbackVersion = !verified && recovery.previousVersionId
        ? { versionId: recovery.previousVersionId, fromWorkerVersion: status.workerVersion, at: new Date().toISOString(), sdk: recovery.previousSdk ?? null } : null;
      recordRecovery(record, { pendingRollback: rollbackVersion });
      // El estado anterior ya no vale para `gate`: la próxima operación vuelve a preguntar.
      known.delete(lockKey);
      if (verified) settings.update(accountId, space.key, { lastFailure: null });
      const backup = recovery.lastBackup?.bookmark
        ? { bookmark: recovery.lastBackup.bookmark, restoreCommand: safety.restoreCommand(recovery.databaseName, recovery.lastBackup.bookmark) } : null;
      return {
        ok: true, updated: true, migrationsApplied, verified, workerVersion: bundled.workerVersion, sdkVersion: sdk.version,
        ...(backup ? { backup } : {}), ...(rollbackVersion ? { rollbackAvailable: true } : {}),
      };
    } catch (error) {
      const known = error instanceof UpdateError || error instanceof SpaceError;
      const code = known ? error.code : 'update_failed';
      const detail = known ? error.detail : undefined;
      settings.update(accountId, space.key, { lastFailure: { error: code, at: Date.now(), targetVersion: bundledVersion } });
      return { ok: false, error: code, ...(detail ? { detail } : {}) };
    } finally {
      running.delete(lockKey);
      if (staging) { try { removeProject(staging); } catch { /* Se limpia en el próximo intento. */ } }
    }
  }

  /**
   * ¿Se puede operar con este espacio? Devuelve el código de error si su
   * versión exige actualizar (el Worker, o esta app) y `null` si se puede.
   * Usa el último estado conocido por `GATE_TTL_MS`; si no hay, pregunta una vez.
   * Si no se puede saber (sin red, espacio caído), no bloquea: la operación
   * misma va a informar el problema real.
   */
  async function gate(accountId, key) {
    const space = typeof key === 'string' ? directory.find(accountId, key) : null;
    if (!space) return null;
    let entry = known.get(`${accountId}:${space.key}`);
    if (!entry || now() - entry.at > GATE_TTL_MS) {
      try { await check(accountId, key); } catch { return null; }
      entry = known.get(`${accountId}:${space.key}`);
    }
    return entry && BLOCKING.has(entry.state) ? GATE_ERROR[entry.state] : null;
  }

  /** Solo quien organiza elige el modo automático. */
  async function setAuto(accountId, key, auto) {
    if (typeof auto !== 'boolean') throw new Error('Solicitud inválida.');
    const space = spaceFor(accountId, key);
    if (space.role !== 'owner') throw new Error('Solo la persona propietaria puede elegir esto.');
    return settings.update(accountId, space.key, { auto });
  }

  async function restoreSdkRecord(record, previous) {
    const worker = path.join(record.folder, 'worker');
    const context = { cwd: existsSync(worker) ? worker : record.folder, recovery: record.recovery };
    if (previous && typeof previous === 'object') await execute(recordSdkInstallSql(previous), context);
    else await execute(`DELETE FROM ${SDK_TABLE} WHERE id = 1`, context);
  }

  /**
   * Vuelve el Worker a la versión que servía antes de la última actualización, si esta
   * no respondió bien. No toca la base: restaurarla es una decisión aparte (`backup`).
   */
  async function rollback(accountId, key) {
    const space = spaceFor(accountId, key);
    const lockKey = `${accountId}:${space.key}`;
    if (running.has(lockKey)) return { ok: false, error: 'update_in_progress' };
    running.add(lockKey);
    try {
      if (space.role !== 'owner') return { ok: false, error: 'owner_required' };
      const record = await findRecord(accountId, space);
      if (!record) return { ok: false, error: 'not_on_this_computer' };
      const pending = record.recovery.pendingRollback;
      if (!pending || typeof pending.versionId !== 'string') return { ok: false, error: 'rollback_unavailable' };
      await safety.rollbackWorker(runWrangler, {
        cwd: record.folder, accountId: record.recovery.accountId, workerName: record.recovery.workerName, versionId: pending.versionId,
      });
      const expected = Number.isInteger(pending.fromWorkerVersion) ? pending.fromWorkerVersion : 1;
      recordRecovery(record, { pendingRollback: null, workerVersion: expected, rolledBackAt: new Date().toISOString() });
      // Los archivos del SDK vuelven con la versión del Worker: lo anotado en D1 también.
      await restoreSdkRecord(record, pending.sdk).catch(() => undefined);
      known.delete(lockKey);
      return { ok: true, rolledBack: true, verified: await verify(accountId, space, expected), workerVersion: expected };
    } catch (error) {
      const expectedError = error instanceof UpdateError || error instanceof SpaceError;
      return { ok: false, error: expectedError ? error.code : 'rollback_failed', ...(expectedError && error.detail ? { detail: error.detail } : {}) };
    } finally {
      running.delete(lockKey);
    }
  }

  return Object.freeze({ check, update, setAuto, rollback, gate, spaceFor });
}

module.exports = {
  createSpaceUpdater, createUpdateSettings, createWranglerRunner, findLocalRecord, parseExecuteRows, publishSpaceLocation, readSpaceLocation,
  LOCK_SECONDS, GATE_TTL_MS,
};
