/**
 * Actualización del Worker y D1 de un espacio (apps/desktop/src/space-version.cjs
 * y space-update.cjs). Cloudflare se simula: `wrangler d1 execute` y
 * `d1 migrations apply` corren sobre un SQLite real, así el bloqueo y el registro
 * de migraciones se comprueban con SQL de verdad.
 */
import { createHash } from 'node:crypto';
import { makeRelease } from './helpers/fake-sdk-release.js';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const { compareVersions, planMigrations, readBundledRelease }: any = load('../../desktop/src/space-version.cjs');
const { createSpaceUpdater, createUpdateSettings, parseExecuteRows, GATE_TTL_MS }: any = load('../../desktop/src/space-update.cjs');
const { createSpaceService }: any = load('../../desktop/src/space-service.cjs');
const { DatabaseSync }: any = load('node:sqlite');
/* eslint-enable @typescript-eslint/no-explicit-any */

const REAL_SDK = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', 'sdk');
const WORKER_URL = 'https://gtm-agent-equipo-1a2b3c4d.cuenta.workers.dev';
const CF_ACCOUNT = 'a'.repeat(32);
const ACCOUNT = 'cuenta-1';
const KEY = 'clave-espacio';
const BOOKMARK = '00000085-0000024c-00004e2f-2ff4a3c1c8b9a1d6e3f0';
const MIGRATIONS = ['0001_space_schema.sql', '0002_accounts.sql', '0003_private_chats.sql'];
const PREVIOUS_VERSION = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('comparación de versiones', () => {
  const bundled = { workerVersion: 3 };
  it.each([
    [{ workerVersion: 3 }, 'current'],
    [{ workerVersion: 2 }, 'update_available'],
    [{ workerVersion: 1 }, 'update_required'],
    [{ workerVersion: 4 }, 'app_update_available'],
    [{ workerVersion: 5 }, 'app_update_required'],
    [{ workerVersion: 3, schemaVersion: 3, appliedSchemaVersion: 2 }, 'update_required'],
    [{ workerVersion: 3, schemaVersion: 3, appliedSchemaVersion: null }, 'current'],
  ])('%j → %s', (remote, state) => {
    expect(compareVersions({ bundled, remote })).toBe(state);
  });

  it('un Worker sin la ruta de versión cuenta como versión 1', () => {
    expect(compareVersions({ bundled: { workerVersion: 2 }, remote: { workerVersion: null } })).toBe('update_available');
    expect(compareVersions({ bundled: { workerVersion: 3 }, remote: {} })).toBe('update_required');
  });

  it('rechaza una versión local inválida', () => {
    expect(() => compareVersions({ bundled: { workerVersion: 0 }, remote: {} })).toThrow();
  });
});

describe('plan de migraciones', () => {
  it('aplica las pendientes en orden de número', () => {
    expect(planMigrations(['0003_c.sql', '0001_a.sql', '0002_b.sql'], ['0001_a.sql']))
      .toEqual({ pending: ['0002_b.sql', '0003_c.sql'], applied: ['0001_a.sql'] });
  });

  it('no repite las aplicadas, con o sin la extensión', () => {
    expect(planMigrations(['0001_a.sql', '0002_b.sql'], ['0001_a', '0002_b.sql']).pending).toEqual([]);
  });

  it('se detiene si D1 tiene migraciones que esta app no conoce', () => {
    expect(() => planMigrations(['0001_a.sql'], ['0001_a.sql', '0002_b.sql'])).toThrow('schema_ahead');
  });

  it('se detiene si falta una intermedia', () => {
    expect(() => planMigrations(['0001_a.sql', '0002_b.sql', '0003_c.sql'], ['0001_a.sql', '0003_c.sql'])).toThrow('schema_gap');
  });
});

describe('lectura de respuestas de D1', () => {
  it('junta las filas de todas las sentencias', () => {
    expect(parseExecuteRows('aviso\n[{"results":[],"success":true},{"results":[{"holder":"x"}],"success":true}]'))
      .toEqual([{ holder: 'x' }]);
    expect(parseExecuteRows('sin json')).toBeNull();
  });
});

type Call = { args: string[]; cwd?: string; accountId?: string };

let root: string;
let repoRoot: string;
let spacesRoot: string;
let dataDirectory: string;
let recordFolder: string;

function writeRepo(workerVersion: number, migrations = MIGRATIONS) {
  const template = path.join(repoRoot, 'apps', 'cloudflare');
  rmSync(template, { recursive: true, force: true });
  mkdirSync(path.join(template, 'src', 'testing'), { recursive: true });
  mkdirSync(path.join(template, 'migrations'), { recursive: true });
  writeFileSync(path.join(template, 'wrangler.toml'), 'name = "gtm-agent-space-service"\nmain = "src/index.ts"\ncompatibility_date = "2026-11-21"\n');
  writeFileSync(path.join(template, 'src', 'index.ts'), `export default { version: ${workerVersion} };\n`);
  writeFileSync(path.join(template, 'src', 'index.test.ts'), 'prueba');
  writeFileSync(path.join(template, 'src', 'testing', 'd1.ts'), 'prueba');
  writeFileSync(path.join(template, '.dev.vars'), 'PASSWORD_PEPPER=no-copiar');
  writeFileSync(path.join(template, 'src', 'release.json'), JSON.stringify({ workerVersion, schemaVersion: migrations.length }));
  // El SDK que trae la app: las fuentes reales (la actualización lo construye y lo publica con el Worker).
  mkdirSync(path.join(repoRoot, 'sdk'), { recursive: true });
  for (const name of ['tracking-sdk.js', 'tracker-qa.js', 'release.json']) copyFileSync(path.join(REAL_SDK, name), path.join(repoRoot, 'sdk', name));
  migrations.forEach((name, index) => writeFileSync(path.join(template, 'migrations', name), `CREATE TABLE t${index + 1} (id INTEGER);`));
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-update-'));
  repoRoot = path.join(root, 'repo');
  spacesRoot = path.join(root, 'spaces');
  dataDirectory = path.join(root, 'data');
  mkdirSync(path.join(repoRoot, 'node_modules'), { recursive: true });
  writeRepo(2);
  recordFolder = path.join(spacesRoot, '1a2b3c4d-Ab12Cd');
  mkdirSync(path.join(recordFolder, 'worker'), { recursive: true });
  writeFileSync(path.join(recordFolder, 'worker', 'marca.txt'), 'versión anterior');
  writeFileSync(path.join(recordFolder, 'recovery.json'), JSON.stringify({
    version: 1, spaceName: 'Equipo', accountId: CF_ACCOUNT, workerName: 'gtm-agent-equipo-1a2b3c4d',
    databaseName: 'gtm-agent-equipo-1a2b3c4d', databaseId: '11111111-2222-4333-8444-555555555555', status: 'ready', workerUrl: WORKER_URL,
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Cloudflare simulado: una base D1 en SQLite y un Worker que informa su versión. */
function fakeCloudflare({ applied = ['0001_space_schema.sql', '0002_accounts.sql'], workerVersion = 1 as number | null,
  failMigration = null as string | null, failDeploy = false, role = 'owner', accounts = [CF_ACCOUNT],
  failBackup = false, deployBroken = false, secrets = ['PASSWORD_PEPPER'], healthy = true, withAccounts = false,
  now = undefined as (() => number) | undefined, storedLocation = null as Record<string, string> | null,
  sdkInstalled = null as { version: string; source: 'bundled' | 'release' } | null, sdkServed = true, sdkSource = undefined as unknown } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
  for (const name of applied) db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(name);
  db.exec('CREATE TABLE members (id TEXT); CREATE TABLE member_credentials (member_id TEXT)');
  db.exec('CREATE TABLE gtm_agent_sdk_install (id INTEGER PRIMARY KEY, version TEXT, source TEXT, manifest_sha256 TEXT, installed_at INTEGER)');
  if (sdkInstalled) {
    db.prepare('INSERT INTO gtm_agent_sdk_install VALUES (1, ?, ?, ?, 1)').run(sdkInstalled.version, sdkInstalled.source, 'c'.repeat(64));
  }
  if (withAccounts) db.exec("INSERT INTO members VALUES ('m1'); INSERT INTO member_credentials VALUES ('m1')");
  const remote = { workerVersion };
  const secretStore = new Map<string, string>(secrets.map((name) => [name, 'valor-existente']));
  const kv = new Map<string, string>();
  const puts: Array<{ name: string; input?: string }> = [];
  const calls: Call[] = [];
  const versionRequests = { count: 0 };
  const location = { stored: storedLocation, saved: [] as unknown[] };
  let deployedFrom: string | null = null;
  let deployedSdk: { files: string[]; manifest: string | null } = { files: [], manifest: null };

  const runWrangler = async (args: string[], options: { cwd?: string; accountId?: string; input?: string } = {}) => {
    calls.push({ args, ...options });
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (args[0] === 'whoami') return ok(JSON.stringify({ loggedIn: true, accounts: accounts.map((id) => ({ id, name: 'Cuenta' })) }));
    if (args[0] === 'd1' && args[1] === 'execute') {
      const sql = args[args.indexOf('--command') + 1];
      try {
        const out = sql.split(';').map((part: string) => part.trim()).filter(Boolean).map((statement: string) => {
          if (/^SELECT/i.test(statement)) return { results: db.prepare(statement).all(), success: true };
          db.prepare(statement).run();
          return { results: [], success: true };
        });
        return ok(JSON.stringify(out));
      } catch (error) { return { code: 1, stdout: '', stderr: (error as Error).message }; }
    }
    if (args[0] === 'd1' && args[1] === 'time-travel') {
      return failBackup ? { code: 1, stdout: '', stderr: 'time travel unavailable' } : ok(JSON.stringify({ bookmark: '00000085-0000024c-00004e2f-2ff4a3c1c8b9a1d6e3f0' }));
    }
    if (args[0] === 'deployments') return ok(JSON.stringify([{ created_on: '2026-12-01T00:00:00Z', versions: [{ version_id: PREVIOUS_VERSION, percentage: 100 }] }]));
    if (args[0] === 'secret' && args[1] === 'list') return ok(JSON.stringify([...secretStore.keys()].map((name) => ({ name }))));
    if (args[0] === 'secret' && args[1] === 'put') { secretStore.set(args[2], options.input ?? ''); puts.push({ name: args[2], input: options.input }); return ok('Success'); }
    if (args[0] === 'kv') {
      if (args[2] === 'list') return ok(JSON.stringify([...kv].map(([title, id]) => ({ id, title }))));
      kv.set(args[3], 'b'.repeat(32));
      return ok(`{ "id": "${'b'.repeat(32)}" }`);
    }
    if (args[0] === 'rollback') { remote.workerVersion = workerVersion; return ok('Successfully rolled back'); }
    if (args[0] === 'd1' && args[1] === 'migrations') {
      const done = new Set(db.prepare('SELECT name FROM d1_migrations').all().map((row: { name: string }) => row.name));
      const files = readdirSync(path.join(options.cwd!, 'migrations')).sort();
      for (const file of files.filter((name) => !done.has(name))) {
        if (file === failMigration) return { code: 1, stdout: '', stderr: `Migration ${file} failed: near "X": syntax error` };
        db.exec(readFileSync(path.join(options.cwd!, 'migrations', file), 'utf8'));
        db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(file);
      }
      return ok('✅');
    }
    if (args[0] === 'deploy') {
      if (failDeploy) return { code: 1, stdout: '', stderr: 'deploy failed' };
      deployedFrom = options.cwd!;
      // Lo que el Worker publicado sirve como archivos estáticos (la carpeta se renombra después de publicar).
      const sdkDirectory = path.join(options.cwd!, 'public', 'sdk', 'v1');
      deployedSdk = existsSync(sdkDirectory)
        ? { files: readdirSync(sdkDirectory).sort(), manifest: readFileSync(path.join(sdkDirectory, 'sdk-manifest.json'), 'utf8') }
        : { files: [], manifest: null };
      if (!deployBroken) remote.workerVersion = JSON.parse(readFileSync(path.join(options.cwd!, 'src', 'release.json'), 'utf8')).workerVersion;
      return ok(`Deployed ${WORKER_URL}`);
    }
    return { code: 1, stdout: '', stderr: 'comando no previsto' };
  };

  const client = {
    request: async ({ path: route, method, body }: { path: string; method?: string; body?: unknown }) => {
      if (route === '/v1/space/location') {
        if (role !== 'owner') return { ok: false, status: 403, error: 'owner_required' };
        if (method === 'PUT') {
          location.saved.push(body);
          return { ok: true, status: 200, data: { location: body } };
        }
        return { ok: true, status: 200, data: { location: location.stored } };
      }
      if (route === '/v1/version') {
        versionRequests.count += 1;
        if (remote.workerVersion === null || remote.workerVersion === 1) return { ok: false, status: 404, error: 'not_found' };
        const installed = db.prepare('SELECT version, source FROM gtm_agent_sdk_install WHERE id = 1').get();
        return { ok: true, status: 200, data: { workerVersion: remote.workerVersion, schemaVersion: 3, appliedSchemaVersion: 3, role, sdk: installed ?? null,
          owner: { email: 'organiza@example.com', displayName: 'Organizadora' } } };
      }
      if (route === '/v1/members') {
        return { ok: true, status: 200, data: { members: [{ id: '1', role: 'owner', email: 'organiza@example.com', displayName: 'Organizadora' }] } };
      }
      return { ok: false, status: 404, error: 'not_found' };
    },
  };

  const directory = { find: (_account: string, key: string) => (key === KEY ? { key: KEY, workerUrl: WORKER_URL, name: 'Equipo', role } : null) };
  const updater = createSpaceUpdater({
    repoRoot, spacesRoot, dataDirectory, client, directory, runWrangler, verifyDelays: [0], ...(now ? { now } : {}),
    verifySdk: async () => sdkServed, ...(sdkSource ? { sdkSource } : {}),
    ...(healthy ? {} : { healthCheck: async () => false }),
  });
  const appliedNames = () => db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map((row: { name: string }) => row.name);
  const lockRows = () => {
    try { return db.prepare('SELECT * FROM gtm_agent_update_lock').all(); } catch { return []; }
  };
  return { db, remote, calls, client, directory, versionRequests, location, updater, appliedNames, lockRows, deployedFrom: () => deployedFrom, deployedSdk: () => deployedSdk, secretStore, puts, kv };
}

function kind(call: Call): string {
  if (call.args[0] === 'secret') return `secret-${call.args[1]}`;
  if (call.args[0] !== 'd1') return call.args[0];
  if (call.args[1] === 'migrations') return 'apply';
  if (call.args[1] === 'time-travel') return 'backup';
  const sql = call.args.at(-1) ?? '';
  if (sql.includes('COUNT(*)')) return 'accounts';
  if (sql.includes('INSERT INTO gtm_agent_update_lock')) return 'lock';
  if (sql.startsWith('DELETE FROM gtm_agent_update_lock')) return 'unlock';
  if (sql.includes('d1_migrations')) return 'list';
  return 'execute';
}
const kinds = (calls: Call[]) => calls.map(kind);

describe('actualización del espacio', () => {
  it('lee la versión de esta instalación y valida sus migraciones', () => {
    expect(readBundledRelease(repoRoot)).toEqual({ workerVersion: 2, schemaVersion: 3, migrations: MIGRATIONS });
    writeRepo(2, MIGRATIONS.slice(0, 2));
    writeFileSync(path.join(repoRoot, 'apps', 'cloudflare', 'src', 'release.json'), JSON.stringify({ workerVersion: 2, schemaVersion: 3 }));
    expect(() => readBundledRelease(repoRoot)).toThrow();
  });

  it('avisa a quien organiza que puede actualizar', async () => {
    const cloud = fakeCloudflare();
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({
      ok: true, state: 'update_available', blocking: false, workerVersion: 1, bundledVersion: 2, role: 'owner', canUpdate: true, reason: null, auto: false,
    });
  });

  it('a quien no organiza le dice quién debe actualizar', async () => {
    const cloud = fakeCloudflare({ role: 'member' });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({
      state: 'update_available', canUpdate: false, reason: 'owner_must_update', owner: { email: 'organiza@example.com', displayName: 'Organizadora' },
    });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'owner_required' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('sin el registro de creación en este equipo, no adivina qué actualizar', async () => {
    rmSync(path.join(recordFolder, 'recovery.json'));
    const cloud = fakeCloudflare();
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ canUpdate: false, reason: 'not_on_this_computer' });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'not_on_this_computer' });
  });

  it('aplica las migraciones pendientes una vez, en orden, y después publica', async () => {
    const cloud = fakeCloudflare();
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toEqual({
      ok: true, updated: true, migrationsApplied: 1, verified: true, workerVersion: 2, sdkVersion: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      backup: { bookmark: BOOKMARK, restoreCommand: `npx wrangler d1 time-travel restore gtm-agent-equipo-1a2b3c4d --bookmark=${BOOKMARK}` },
    });
    expect(cloud.appliedNames()).toEqual(MIGRATIONS);
    expect(kinds(cloud.calls)).toEqual([
      // 'execute' son las lecturas y escrituras del SDK en D1: el SDK anterior antes de publicar y la versión nueva después.
      'whoami', 'lock', 'list', 'backup', 'deployments', 'secret-list', 'accounts', 'execute', 'apply', 'list', 'deploy', 'unlock', 'execute',
    ]);
    // Todo contra la cuenta y la base del registro; nunca se tocan los secretos.
    expect(cloud.calls.filter((call) => call.args[0] !== 'whoami').every((call) => call.accountId === CF_ACCOUNT)).toBe(true);
    expect(cloud.calls.some((call) => call.args[0] === 'secret' && call.args[1] !== 'list')).toBe(false);
    expect(cloud.puts).toEqual([]);
    expect(cloud.lockRows()).toEqual([]);
    // La carpeta del espacio quedó con el código nuevo y la misma base, sin pruebas ni variables locales.
    const worker = path.join(recordFolder, 'worker');
    expect(readFileSync(path.join(worker, 'wrangler.toml'), 'utf8')).toContain('database_id = "11111111-2222-4333-8444-555555555555"');
    expect(readFileSync(path.join(worker, 'wrangler.toml'), 'utf8')).toContain('name = "gtm-agent-equipo-1a2b3c4d"');
    expect(existsSync(path.join(worker, 'marca.txt'))).toBe(false);
    expect(existsSync(path.join(worker, '.dev.vars'))).toBe(false);
    expect(existsSync(path.join(worker, 'src', 'index.test.ts'))).toBe(false);
    expect(existsSync(path.join(worker, 'src', 'testing'))).toBe(false);
    expect(readdirSync(recordFolder).sort()).toEqual(['recovery.json', 'worker']);
    expect(JSON.parse(readFileSync(path.join(recordFolder, 'recovery.json'), 'utf8'))).toMatchObject({ status: 'ready', workerVersion: 2 });
    expect(existsSync(path.join(repoRoot, 'node_modules'))).toBe(true);

    // Repetir no vuelve a aplicar nada.
    cloud.calls.length = 0;
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: false, state: 'current' });
    expect(cloud.calls).toHaveLength(0);
  });

  it('si una migración falla, no publica, libera el bloqueo y permite reintentar', async () => {
    writeRepo(2, [...MIGRATIONS, '0004_nueva.sql']);
    const cloud = fakeCloudflare({ failMigration: '0004_nueva.sql' });
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: false, error: 'migration_failed' });
    expect(result.detail).toContain('0004_nueva.sql');
    expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    expect(cloud.remote.workerVersion).toBe(1);
    // La anterior a la que falló quedó aplicada y registrada: no se repetirá.
    expect(cloud.appliedNames()).toEqual(MIGRATIONS);
    expect(cloud.lockRows()).toEqual([]);
    expect(readFileSync(path.join(recordFolder, 'worker', 'marca.txt'), 'utf8')).toBe('versión anterior');
    expect(readdirSync(recordFolder).sort()).toEqual(['recovery.json', 'worker']);
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ lastFailure: { error: 'migration_failed', targetVersion: 2 } });

    // Corregida la migración, el reintento aplica solo la pendiente y publica.
    writeRepo(2, [...MIGRATIONS, '0004_nueva.sql']);
    const retry = fakeCloudflare({ applied: MIGRATIONS });
    await expect(retry.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, migrationsApplied: 1 });
    await expect(retry.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ state: 'current', lastFailure: null });
  });

  it('si publicar falla, las migraciones quedan aplicadas y el reintento solo publica', async () => {
    const cloud = fakeCloudflare({ failDeploy: true });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'deploy_failed' });
    expect(cloud.appliedNames()).toEqual(MIGRATIONS);
    expect(cloud.lockRows()).toEqual([]);
  });

  it('no actualiza si otro computador tiene el bloqueo vigente', async () => {
    const cloud = fakeCloudflare();
    cloud.db.exec(`CREATE TABLE gtm_agent_update_lock (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      INSERT INTO gtm_agent_update_lock VALUES (1, '${'b'.repeat(32)}', unixepoch(), unixepoch() + 600);`);
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'update_locked' });
    expect(cloud.calls.some((call) => call.args[1] === 'migrations' || call.args[0] === 'deploy')).toBe(false);
    // El bloqueo ajeno sigue en su lugar.
    expect(cloud.lockRows()).toEqual([expect.objectContaining({ holder: 'b'.repeat(32) })]);
  });

  it('toma un bloqueo vencido', async () => {
    const cloud = fakeCloudflare();
    cloud.db.exec(`CREATE TABLE gtm_agent_update_lock (id INTEGER PRIMARY KEY CHECK (id = 1), holder TEXT NOT NULL, acquired_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      INSERT INTO gtm_agent_update_lock VALUES (1, '${'b'.repeat(32)}', unixepoch() - 4000, unixepoch() - 10);`);
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: true });
  });

  it('dos intentos a la vez en este equipo: solo corre uno', async () => {
    const cloud = fakeCloudflare();
    const [first, second] = await Promise.all([cloud.updater.update(ACCOUNT, KEY), cloud.updater.update(ACCOUNT, KEY)]);
    expect([first.ok, second.error]).toEqual([true, 'update_in_progress']);
  });

  it('se detiene si D1 tiene migraciones más nuevas que esta app', async () => {
    const cloud = fakeCloudflare({ applied: [...MIGRATIONS, '0004_futura.sql'] });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'app_update_required' });
    expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
  });

  it('exige la sesión de Cloudflare de la cuenta del espacio', async () => {
    const cloud = fakeCloudflare({ accounts: ['c'.repeat(32)] });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'cloudflare_account_unavailable' });
    expect(cloud.calls).toHaveLength(1);
  });

  it('un espacio más nuevo que la app no se toca', async () => {
    const cloud = fakeCloudflare({ workerVersion: 4 });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ state: 'app_update_required', blocking: true, canUpdate: false, reason: null });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: false, state: 'app_update_required' });
  });

  it('solo la persona propietaria elige el modo automático, y queda guardado', async () => {
    const cloud = fakeCloudflare();
    await expect(cloud.updater.setAuto(ACCOUNT, KEY, true)).resolves.toMatchObject({ auto: true });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ auto: true });
    expect(createUpdateSettings({ dataDirectory }).get(ACCOUNT, KEY).auto).toBe(true);
    const member = fakeCloudflare({ role: 'member' });
    await expect(member.updater.setAuto(ACCOUNT, KEY, true)).rejects.toThrow('Solo la persona propietaria');
  });
});

describe('bloqueo de un espacio que exige actualizar', () => {
  it('con «Actualización necesaria» las operaciones del espacio no llegan al Worker; al actualizar se liberan', async () => {
    writeRepo(3);
    let clock = 1_000_000;
    const cloud = fakeCloudflare({ workerVersion: 1, now: () => clock });
    const requested: string[] = [];
    const service = createSpaceService({
      proofKeys: {},
      directory: { ...cloud.directory, save: () => undefined, remove: () => undefined },
      client: { request: async (input: { path: string }) => { requested.push(input.path); return cloud.client.request(input); } },
      compatibility: cloud.updater.gate,
    });

    await expect(service.run(ACCOUNT, KEY, 'list-members', {})).resolves.toEqual({ ok: false, status: 0, error: 'space_update_required' });
    expect(requested).not.toContain('/v1/members');
    // El estado se reutiliza: no pregunta la versión en cada operación.
    const asked = cloud.versionRequests.count;
    await service.run(ACCOUNT, KEY, 'list-members', {});
    expect(cloud.versionRequests.count).toBe(asked);

    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: true, workerVersion: 3 });
    await expect(service.run(ACCOUNT, KEY, 'list-members', {})).resolves.toMatchObject({ ok: true });
    expect(requested).toContain('/v1/members');

    // Pasado el plazo vuelve a preguntar.
    clock += GATE_TTL_MS + 1;
    const before = cloud.versionRequests.count;
    await cloud.updater.gate(ACCOUNT, KEY);
    expect(cloud.versionRequests.count).toBe(before + 1);
  });

  it('un espacio más nuevo que esta app también se bloquea, y sin poder saberlo no se bloquea', async () => {
    writeRepo(2);
    const ahead = fakeCloudflare({ workerVersion: 4 });
    await expect(ahead.updater.gate(ACCOUNT, KEY)).resolves.toBe('app_update_required');
    const available = fakeCloudflare({ workerVersion: 1 });
    await expect(available.updater.gate(ACCOUNT, KEY)).resolves.toBeNull();
    const offline = createSpaceUpdater({
      repoRoot, spacesRoot, dataDirectory, directory: available.directory, runWrangler: async () => ({ code: 1, stdout: '', stderr: '' }),
      client: { request: async () => ({ ok: false, status: 0, error: 'network_error' }) },
    });
    await expect(offline.gate(ACCOUNT, KEY)).resolves.toBeNull();
  });
});

describe('actualizar desde otro computador con la ubicación guardada en el espacio', () => {
  const STORED = {
    cloudflareAccountId: CF_ACCOUNT, workerName: 'gtm-agent-equipo-1a2b3c4d', databaseName: 'gtm-agent-equipo-1a2b3c4d',
    databaseId: '11111111-2222-4333-8444-555555555555',
  };

  it('al actualizar desde el computador de la creación, el espacio guarda dónde vive (sin secretos)', async () => {
    const cloud = fakeCloudflare();
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: true });
    expect(cloud.location.saved).toEqual([STORED]);
    expect(JSON.stringify(cloud.location.saved)).not.toMatch(/PEPPER|SECRET|token/i);
  });

  it('sin el registro local usa la ubicación del espacio, con la cuenta de Cloudflare de esa ubicación', async () => {
    rmSync(path.join(recordFolder, 'recovery.json'));
    const cloud = fakeCloudflare({ storedLocation: STORED });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ canUpdate: true, reason: null });

    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: true, updated: true, migrationsApplied: 1, workerVersion: 2 });
    expect(cloud.appliedNames()).toEqual(MIGRATIONS);
    expect(cloud.calls.filter((call) => call.args[0] !== 'whoami').every((call) => call.accountId === CF_ACCOUNT)).toBe(true);
    // Trabaja en una carpeta propia de la app, no en la de otro espacio, y no inventa un registro de creación.
    const workFolder = path.dirname(cloud.calls.find((call) => call.args[0] === 'deploy')!.cwd!);
    expect(workFolder.startsWith(path.join(dataDirectory, 'space-workers'))).toBe(true);
    expect(readFileSync(path.join(workFolder, 'worker', 'wrangler.toml'), 'utf8')).toContain('database_id = "11111111-2222-4333-8444-555555555555"');
    expect(existsSync(path.join(workFolder, 'recovery.json'))).toBe(false);
  });

  it('sin sesión de Wrangler en esa cuenta no publica nada', async () => {
    rmSync(path.join(recordFolder, 'recovery.json'));
    const cloud = fakeCloudflare({ storedLocation: STORED, accounts: ['b'.repeat(32)] });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'cloudflare_account_unavailable' });
    expect(kinds(cloud.calls)).toEqual(['whoami']);
  });

  it('una ubicación inválida cuenta como si no hubiera', async () => {
    rmSync(path.join(recordFolder, 'recovery.json'));
    const cloud = fakeCloudflare({ storedLocation: { ...STORED, workerName: '../otro' } });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ canUpdate: false, reason: 'not_on_this_computer' });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'not_on_this_computer' });
    expect(cloud.calls).toHaveLength(0);
  });
});

describe('red de seguridad de la actualización', () => {
  const recovery = () => JSON.parse(readFileSync(path.join(recordFolder, 'recovery.json'), 'utf8'));
  const withManifest = (manifest: unknown, workerVersion = 2) => {
    writeRepo(workerVersion);
    writeFileSync(path.join(repoRoot, 'apps', 'cloudflare', 'src', 'release.json'),
      JSON.stringify({ workerVersion, schemaVersion: MIGRATIONS.length, manifest }));
  };
  const BASE_BINDINGS = { d1: ['DB'], kv: [] as string[], r2: [], queues: [], vars: {} };
  const PEPPER = { name: 'PASSWORD_PEPPER', since: 1, lifecycle: 'permanent', neverRegenerate: true };

  it('anota el marcador de D1 antes de migrar y cómo restaurar la base', async () => {
    const cloud = fakeCloudflare();
    await cloud.updater.update(ACCOUNT, KEY);
    const order = kinds(cloud.calls);
    expect(order.indexOf('backup')).toBeGreaterThan(-1);
    expect(order.indexOf('backup')).toBeLessThan(order.indexOf('apply'));
    expect(recovery()).toMatchObject({
      lastBackup: { bookmark: BOOKMARK, toVersion: 2 }, previousVersionId: PREVIOUS_VERSION, workerVersion: 2, status: 'ready',
    });
  });

  it('sin marcador de D1 no migra ni publica y libera el bloqueo', async () => {
    const cloud = fakeCloudflare({ failBackup: true });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'backup_failed' });
    expect(cloud.calls.some((call) => call.args[1] === 'migrations' || call.args[0] === 'deploy')).toBe(false);
    expect(cloud.appliedNames()).toEqual(['0001_space_schema.sql', '0002_accounts.sql']);
    expect(cloud.lockRows()).toEqual([]);
  });

  it('sin migraciones pendientes no hace falta marcador', async () => {
    const cloud = fakeCloudflare({ applied: MIGRATIONS });
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: true, updated: true, migrationsApplied: 0, verified: true });
    expect(result.backup).toBeUndefined();
    expect(kinds(cloud.calls)).not.toContain('backup');
  });

  it('si el servicio nuevo no responde, ofrece volver a la versión anterior y lo hace a pedido', async () => {
    writeRepo(3);
    const cloud = fakeCloudflare({ workerVersion: 2, deployBroken: true });
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: true, updated: true, verified: false, rollbackAvailable: true });
    expect(recovery().pendingRollback).toMatchObject({ versionId: PREVIOUS_VERSION, fromWorkerVersion: 2 });
    await expect(cloud.updater.check(ACCOUNT, KEY)).resolves.toMatchObject({ rollbackAvailable: true });

    const back = await cloud.updater.rollback(ACCOUNT, KEY);
    expect(back).toEqual({ ok: true, rolledBack: true, verified: true, workerVersion: 2 });
    const call = cloud.calls.find((item) => item.args[0] === 'rollback')!;
    expect(call.args.slice(0, 4)).toEqual(['rollback', PREVIOUS_VERSION, '--name', 'gtm-agent-equipo-1a2b3c4d']);
    expect(call.args).toContain('--yes');
    expect(call.accountId).toBe(CF_ACCOUNT);
    expect(recovery()).toMatchObject({ pendingRollback: null, workerVersion: 2 });
    // La base no se toca al volver atrás.
    expect(cloud.appliedNames()).toEqual(MIGRATIONS);
    await expect(cloud.updater.rollback(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'rollback_unavailable' });
  });

  it('un fallo de la comprobación de salud también ofrece volver', async () => {
    const cloud = fakeCloudflare({ healthy: false });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, verified: false, rollbackAvailable: true });
  });

  it('al actualizar bien no queda nada que revertir', async () => {
    const cloud = fakeCloudflare();
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result.rollbackAvailable).toBeUndefined();
    expect(recovery().pendingRollback ?? null).toBeNull();
    await expect(cloud.updater.rollback(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'rollback_unavailable' });
  });

  it('volver atrás es solo para quien organiza y exige el registro de este equipo', async () => {
    await expect(fakeCloudflare({ role: 'member' }).updater.rollback(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'owner_required' });
    rmSync(path.join(recordFolder, 'recovery.json'));
    await expect(fakeCloudflare().updater.rollback(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'not_on_this_computer' });
  });

  it('crea solo el secreto nuevo que declara el manifiesto, una vez, y no toca los existentes', async () => {
    withManifest({ bindings: BASE_BINDINGS, secrets: [PEPPER, { name: 'NEW_SECRET', since: 2, lifecycle: 'permanent' },
      { name: 'SETUP_SECRET', since: 1, lifecycle: 'setup' }] });
    const cloud = fakeCloudflare();
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, verified: true });
    expect(cloud.puts).toHaveLength(1);
    expect(cloud.puts[0]).toMatchObject({ name: 'NEW_SECRET' });
    expect(cloud.puts[0]!.input).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(cloud.secretStore.get('PASSWORD_PEPPER')).toBe('valor-existente');
    // El valor nunca viaja por argumentos.
    const value = cloud.puts[0]!.input!.trim();
    expect(cloud.calls.some((call) => call.args.join(' ').includes(value))).toBe(false);
    expect(recovery().createdByUpdate.secrets).toEqual(['NEW_SECRET']);
    // No se recrea el secreto de alta, que ya no existe después de crear el espacio.
    expect(cloud.secretStore.has('SETUP_SECRET')).toBe(false);
  });

  it('no crea de nuevo PASSWORD_PEPPER si falta y el espacio ya tiene cuentas', async () => {
    withManifest({ bindings: BASE_BINDINGS, secrets: [PEPPER] });
    const cloud = fakeCloudflare({ secrets: [], withAccounts: true });
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false, error: 'secret_missing_protected' });
    expect(cloud.puts).toEqual([]);
    expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    expect(cloud.lockRows()).toEqual([]);
  });

  it('crea un recurso nuevo del manifiesto, lo conecta y no lo repite en la siguiente actualización', async () => {
    withManifest({ bindings: { ...BASE_BINDINGS, kv: ['CACHE'] }, secrets: [PEPPER] });
    const cloud = fakeCloudflare();
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, verified: true });
    expect(cloud.kv.get('gtm-agent-equipo-1a2b3c4d-cache')).toBe('b'.repeat(32));
    const toml = readFileSync(path.join(recordFolder, 'worker', 'wrangler.toml'), 'utf8');
    expect(toml).toContain('[[kv_namespaces]]');
    expect(toml).toContain(`binding = "CACHE"\nid = "${'b'.repeat(32)}"`);
    expect(recovery().resources.kv).toEqual({ CACHE: 'b'.repeat(32) });

    // Una versión más nueva: el recurso ya conectado no se vuelve a crear.
    withManifest({ bindings: { ...BASE_BINDINGS, kv: ['CACHE'] }, secrets: [PEPPER] }, 3);
    cloud.remote.workerVersion = 2;
    cloud.calls.length = 0;
    await cloud.updater.update(ACCOUNT, KEY);
    expect(cloud.calls.some((call) => call.args[0] === 'kv')).toBe(false);
    expect(readFileSync(path.join(recordFolder, 'worker', 'wrangler.toml'), 'utf8')).toContain('[[kv_namespaces]]');
  });

  it('un manifiesto inválido detiene la actualización antes de tocar nada', async () => {
    withManifest({ bindings: { d1: ['OTRO'], kv: [], r2: [], queues: [] }, secrets: [] });
    const cloud = fakeCloudflare();
    await expect(cloud.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: false });
    expect(cloud.calls.some((call) => call.args[1] === 'migrations' || call.args[0] === 'deploy')).toBe(false);
    expect(cloud.lockRows()).toEqual([]);
  });
});

describe('marca de un espacio anterior a 0007 (gtm_agent_space_meta)', () => {
  // Las migraciones reales de la marca: 0007 crea la tabla con el nombre anterior y 0009 la pasa al nombre actual.
  // De 0009 va solo la parte de la marca: sin 0008 (el SDK), esta prueba no publica archivos del SDK.
  const readMigration = (name: string) => readFileSync(new URL(`../../cloudflare/migrations/${name}`, import.meta.url), 'utf8');
  const renameMeta = readMigration('0009_rename_tables.sql').split('CREATE TABLE gtm_agent_sdk_install')[0];
  const WITH_META = [...MIGRATIONS, '0004_d.sql', '0005_e.sql', '0006_f.sql', '0007_space_meta.sql', '0008_rename_meta.sql'];
  const realSql = new Map([['0007_space_meta.sql', readMigration('0007_space_meta.sql')], ['0008_rename_meta.sql', renameMeta]]);
  const withMetaRepo = () => {
    writeRepo(3, WITH_META);
    for (const [name, sql] of realSql) writeFileSync(path.join(repoRoot, 'apps', 'cloudflare', 'migrations', name), sql);
  };
  const metaRows = (db: { prepare: (sql: string) => { all: () => unknown[] } }) =>
    db.prepare('SELECT marker, space_id AS spaceId, owner_email_hash AS ownerHash, name, worker_name AS workerName, worker_url AS workerUrl, worker_version AS workerVersion, schema_version AS schemaVersion, state FROM gtm_agent_space_meta').all() as Array<Record<string, unknown>>;

  it('al actualizar, la sesión de quien organiza escribe la marca con el hash de su correo, ya lista', async () => {
    withMetaRepo();
    const cloud = fakeCloudflare();
    await expect(cloud.updater.update(ACCOUNT, KEY, { ownerEmail: ' Organiza@Example.com ' })).resolves.toMatchObject({ ok: true, updated: true, workerVersion: 3 });
    const [meta] = metaRows(cloud.db);
    expect(meta).toMatchObject({
      marker: 'gtm-agent-space', name: 'Equipo', workerName: 'gtm-agent-equipo-1a2b3c4d', workerUrl: WORKER_URL,
      workerVersion: 3, schemaVersion: 8, state: 'ready',
    });
    // Mismo esquema que la creación (space-meta.cjs): sal = identificador del espacio, correo normalizado.
    const expected = createHash('sha256').update(`gtm-agent-owner-v1:${meta!.spaceId}:organiza@example.com`, 'utf8').digest('hex');
    expect(meta!.ownerHash).toBe(expected);
    expect(JSON.stringify(metaRows(cloud.db))).not.toMatch(/organiza@example\.com/i);
  });

  it('no reemplaza una marca existente ni la escribe sin la sesión', async () => {
    withMetaRepo();
    const first = fakeCloudflare();
    await first.updater.update(ACCOUNT, KEY, { ownerEmail: 'organiza@example.com' });
    const [before] = metaRows(first.db);
    // Otra actualización (el Worker vuelve a quedar atrás) con otro correo: la marca no cambia.
    first.remote.workerVersion = 1;
    await first.updater.update(ACCOUNT, KEY, { ownerEmail: 'otra@example.com' });
    expect(metaRows(first.db)).toEqual([before]);

    const withoutSession = fakeCloudflare();
    await expect(withoutSession.updater.update(ACCOUNT, KEY)).resolves.toMatchObject({ ok: true, updated: true });
    expect(metaRows(withoutSession.db)).toEqual([]);
  });
});


describe('SDK de tracking que sirve el Worker del espacio', () => {
  const sdkRow = (cloud: ReturnType<typeof fakeCloudflare>) =>
    cloud.db.prepare('SELECT version, source, manifest_sha256 AS sha FROM gtm_agent_sdk_install WHERE id = 1').get() as { version: string; source: string; sha: string } | undefined;
  const bundledVersion = () => JSON.parse(readFileSync(path.join(repoRoot, 'sdk', 'release.json'), 'utf8')) && /__trackingSdkVersion\s*=\s*'([\d.]+)'/.exec(readFileSync(path.join(repoRoot, 'sdk', 'tracking-sdk.js'), 'utf8'))![1];

  it('una actualización del Worker publica el SDK de la app junto con el código y anota su versión', async () => {
    const cloud = fakeCloudflare({ sdkInstalled: { version: '1.0.0', source: 'bundled' } });
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: true, updated: true, verified: true, sdkVersion: bundledVersion() });
    expect(cloud.deployedSdk().files).toEqual(['sdk-manifest.json', 'tracker-qa.js', 'tracking-sdk.js']);
    const row = sdkRow(cloud)!;
    expect(row).toMatchObject({ version: bundledVersion(), source: 'bundled' });
    expect(row.sha).toBe(createHash('sha256').update(cloud.deployedSdk().manifest!).digest('hex'));
  });

  it('no baja de versión: si el espacio ya sirve un SDK más nuevo que el de la app y no hay copia verificada, no publica nada', async () => {
    writeRepo(3);
    const cloud = fakeCloudflare({ workerVersion: 2, sdkInstalled: { version: '9.0.0', source: 'release' } });
    expect(await cloud.updater.update(ACCOUNT, KEY)).toMatchObject({ ok: false, error: 'sdk_newer_than_local' });
    expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    expect(sdkRow(cloud)).toMatchObject({ version: '9.0.0' });
    expect(cloud.lockRows()).toEqual([]);
  });

  it('con la copia verificada de ese lanzamiento, vuelve a publicarlo en vez del de la app', async () => {
    writeRepo(3);
    const built = makeRelease({ version: '9.0.0' });
    const cloud = fakeCloudflare({ workerVersion: 2, sdkInstalled: { version: '9.0.0', source: 'release' }, sdkSource: { loadCached: () => built.bundle } });
    expect(await cloud.updater.update(ACCOUNT, KEY)).toMatchObject({ ok: true, verified: true, sdkVersion: '9.0.0' });
    expect(JSON.parse(cloud.deployedSdk().manifest!).version).toBe('9.0.0');
    expect(sdkRow(cloud)).toMatchObject({ version: '9.0.0', source: 'release' });
  });

  it('una copia más vieja que lo instalado tampoco sirve', async () => {
    writeRepo(3);
    const built = makeRelease({ version: '8.0.0' });
    const cloud = fakeCloudflare({ workerVersion: 2, sdkInstalled: { version: '9.0.0', source: 'release' }, sdkSource: { loadCached: () => built.bundle } });
    expect(await cloud.updater.update(ACCOUNT, KEY)).toMatchObject({ ok: false, error: 'sdk_newer_than_local' });
  });

  it('si el Worker no sirve el SDK publicado, no se da por bueno ni se anota: ofrece volver y restaura la versión anterior anotada', async () => {
    const cloud = fakeCloudflare({ sdkInstalled: { version: '1.0.0', source: 'bundled' }, sdkServed: false });
    const result = await cloud.updater.update(ACCOUNT, KEY);
    expect(result).toMatchObject({ ok: true, updated: true, verified: false, rollbackAvailable: true });
    // No se anotó el nuevo: sigue lo que había.
    expect(sdkRow(cloud)).toMatchObject({ version: '1.0.0', source: 'bundled' });
    expect(await cloud.updater.rollback(ACCOUNT, KEY)).toMatchObject({ ok: true, rolledBack: true });
    expect(sdkRow(cloud)).toMatchObject({ version: '1.0.0', source: 'bundled', sha: 'c'.repeat(64) });
  });

  it('volver atrás deja sin anotación un espacio que no tenía ninguna', async () => {
    const cloud = fakeCloudflare({ sdkServed: false });
    expect((await cloud.updater.update(ACCOUNT, KEY)).rollbackAvailable).toBe(true);
    expect(await cloud.updater.rollback(ACCOUNT, KEY)).toMatchObject({ ok: true });
    expect(sdkRow(cloud)).toBeUndefined();
  });

  describe('publicar solo el SDK (Actualizar SDK)', () => {
    const current = (options: Record<string, unknown> = {}) => fakeCloudflare({ applied: MIGRATIONS, workerVersion: 2, sdkInstalled: { version: '1.0.0', source: 'bundled' }, ...options });
    const newer = (version = '9.9.9') => makeRelease({ version }).bundle;

    it('sube la versión nueva sin migraciones, con respaldo y vuelta atrás, y la anota como lanzamiento', async () => {
      const cloud = current();
      const sdk = newer();
      const result = await cloud.updater.update(ACCOUNT, KEY, { sdk });
      expect(result).toMatchObject({ ok: true, updated: true, verified: true, migrationsApplied: 0, sdkVersion: '9.9.9' });
      expect(kinds(cloud.calls)).not.toContain('apply');
      expect(kinds(cloud.calls).filter((name) => name === 'deploy')).toHaveLength(1);
      expect(JSON.parse(cloud.deployedSdk().manifest!).version).toBe('9.9.9');
      expect(sdkRow(cloud)).toMatchObject({ version: '9.9.9', source: 'release' });
      expect(cloud.lockRows()).toEqual([]);
    });

    it('exige el Worker y el esquema al día', async () => {
      const cloud = current({ applied: ['0001_space_schema.sql'], workerVersion: 1 });
      expect(await cloud.updater.update(ACCOUNT, KEY, { sdk: newer() })).toEqual({ ok: false, error: 'space_not_current' });
      expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    });

    it('solo quien organiza, y solo hacia una versión más nueva', async () => {
      const member = current({ role: 'member' });
      expect(await member.updater.update(ACCOUNT, KEY, { sdk: newer() })).toEqual({ ok: false, error: 'owner_required' });
      expect(member.calls).toHaveLength(0);
      const same = current({ sdkInstalled: { version: '9.9.9', source: 'release' } });
      expect(await same.updater.update(ACCOUNT, KEY, { sdk: newer('9.9.9') })).toEqual({ ok: false, error: 'sdk_not_newer' });
      expect(await same.updater.update(ACCOUNT, KEY, { sdk: newer('9.9.8') })).toEqual({ ok: false, error: 'sdk_not_newer' });
      expect(same.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    });

    it('un paquete cuyos archivos no coinciden con su manifiesto no se escribe ni se publica', async () => {
      const cloud = current();
      const sdk = newer();
      const tampered = { ...sdk, files: sdk.files.map((file) => (file.name === 'tracking-sdk.js' ? { ...file, content: `${file.content}// extra` } : file)) };
      expect(await cloud.updater.update(ACCOUNT, KEY, { sdk: tampered })).toMatchObject({ ok: false, error: 'update_failed' });
      expect(cloud.calls.some((call) => call.args[0] === 'deploy')).toBe(false);
    });
  });
});
