/**
 * Cloudflare simulado para las pruebas de ciclo de vida de espacios: una cuenta con
 * bases D1 (SQLite real, con las migraciones reales), Workers con secretos y
 * despliegues, y la interfaz `runWrangler(args, { cwd, accountId, input })` que usan
 * `space-provisioner`, `space-discovery`, `space-cleanup` y `space-update`.
 * Nunca habla con la red.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const { DatabaseSync }: any = createRequire(import.meta.url)('node:sqlite');

export const CF_ACCOUNT = 'a'.repeat(32);
export type Call = { args: string[]; cwd?: string; accountId?: string; input?: string };
type Db = { uuid: string; sqlite: any };
type Worker = { url: string; secrets: Map<string, string>; deployments: Array<{ id: string; created_on: string; versions: Array<{ version_id: string; percentage: number }> }>; deployedFrom: string | null };

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });

export function createFakeCloudflare({ accounts = [CF_ACCOUNT], subdomain = 'cuenta' } = {}) {
  const databases = new Map<string, Db>();
  const workers = new Map<string, Worker>();
  const kv = new Map<string, string>();
  const buckets = new Set<string>();
  const queues = new Set<string>();
  const calls: Call[] = [];
  const failures: Array<{ match: (call: Call) => boolean; once: boolean; message: string }> = [];
  let clock = Date.UTC(2026, 11, 6);

  /** Hace fallar la próxima llamada que cumpla `match` (o todas, con `once: false`). */
  const failOn = (match: (call: Call) => boolean, { once = true, message = 'boom' } = {}) => { failures.push({ match, once, message }); };
  const clearFailures = () => { failures.length = 0; };

  const workerNameFrom = (call: Call) => {
    const flag = call.args.indexOf('--name');
    if (flag !== -1) return call.args[flag + 1]!;
    try { return /^name = "([^"]+)"/m.exec(readFileSync(path.join(call.cwd!, 'wrangler.toml'), 'utf8'))?.[1]; } catch { return undefined; }
  };

  function migrate(db: Db, cwd: string) {
    db.sqlite.exec('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
    const done = new Set(db.sqlite.prepare('SELECT name FROM d1_migrations').all().map((row: { name: string }) => row.name));
    for (const file of readdirSync(path.join(cwd, 'migrations')).filter((name) => name.endsWith('.sql')).sort()) {
      if (done.has(file)) continue;
      db.sqlite.exec(readFileSync(path.join(cwd, 'migrations', file), 'utf8'));
      db.sqlite.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(file);
    }
  }

  function execute(db: Db, sql: string) {
    const out: Array<{ results: unknown[]; success: boolean }> = [];
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
      if (/^(SELECT|WITH)\b/i.test(statement)) out.push({ results: db.sqlite.prepare(statement).all(), success: true });
      else { db.sqlite.prepare(statement).run(); out.push({ results: [], success: true }); }
    }
    return out;
  }

  const runWrangler = async (args: string[], options: { cwd?: string; accountId?: string; input?: string } = {}) => {
    const call: Call = { args, ...options };
    calls.push(call);
    const injected = failures.findIndex((item) => item.match(call));
    if (injected !== -1) {
      const item = failures[injected]!;
      if (item.once) failures.splice(injected, 1);
      return fail(item.message);
    }
    if (options.accountId && !accounts.includes(options.accountId)) return fail('Account not found');
    const [a, b, c] = args;

    if (a === 'whoami') return ok(JSON.stringify({ loggedIn: true, accounts: accounts.map((id) => ({ id, name: 'Cuenta' })) }));
    if (a === 'd1' && b === 'list') return ok(JSON.stringify([...databases].map(([name, db]) => ({ uuid: db.uuid, name }))));
    if (a === 'd1' && b === 'create') {
      if (databases.has(c!)) return fail('A database with that name already exists [code: 7502]');
      const uuid = randomUUID();
      databases.set(c!, { uuid, sqlite: new DatabaseSync(':memory:') });
      return ok(`✅ Successfully created DB '${c}'\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${c}"\ndatabase_id = "${uuid}"`);
    }
    if (a === 'd1' && b === 'delete') return databases.delete(c!) ? ok('Deleted') : fail('Database not found');
    if (a === 'd1' && b === 'migrations') {
      const db = databases.get(args[3]!);
      if (!db) return fail('Database not found');
      try { migrate(db, options.cwd!); } catch (error) { return fail(`Migration failed: ${(error as Error).message}`); }
      return ok('✅');
    }
    if (a === 'd1' && b === 'execute') {
      const db = databases.get(c!);
      if (!db) return fail('Database not found');
      try { return ok(JSON.stringify(execute(db, args[args.indexOf('--command') + 1]!))); } catch (error) { return fail((error as Error).message); }
    }
    if (a === 'd1' && b === 'time-travel') {
      if (!databases.has(c!)) return fail('Database not found');
      return ok(JSON.stringify({ bookmark: '00000085-0000024c-00004e2f-2ff4a3c1c8b9a1d6e3f0', timestamp: new Date(clock).toISOString() }));
    }
    if (a === 'deployments' && b === 'list') {
      const worker = workers.get(workerNameFrom(call)!);
      return worker ? ok(JSON.stringify(worker.deployments)) : fail('This Worker does not exist on your account. [code: 10007]');
    }
    if (a === 'deploy') {
      const name = workerNameFrom(call)!;
      let worker = workers.get(name);
      if (!worker) { worker = { url: `https://${name}.${subdomain}.workers.dev`, secrets: new Map(), deployments: [], deployedFrom: null }; workers.set(name, worker); }
      const version = randomUUID();
      clock += 60_000;
      worker.deployments.push({ id: randomUUID(), created_on: new Date(clock).toISOString(), versions: [{ version_id: version, percentage: 100 }] });
      worker.deployedFrom = options.cwd!;
      return ok(`Uploaded ${name}\nDeployed ${name} triggers\n  ${worker.url}\nCurrent Version ID: ${version}`);
    }
    if (a === 'rollback') {
      const worker = workers.get(workerNameFrom(call)!);
      if (!worker) return fail('Worker not found');
      clock += 60_000;
      worker.deployments.push({ id: randomUUID(), created_on: new Date(clock).toISOString(), versions: [{ version_id: b!, percentage: 100 }] });
      return ok('Successfully rolled back');
    }
    if (a === 'delete') {
      return workers.delete(workerNameFrom(call)!) ? ok('Successfully deleted') : fail('Worker not found [code: 10007]');
    }
    if (a === 'secret' && b === 'list') {
      const worker = workers.get(workerNameFrom(call)!);
      return worker ? ok(JSON.stringify([...worker.secrets.keys()].map((name) => ({ name, type: 'secret_text' })))) : fail('Worker not found');
    }
    if (a === 'secret' && b === 'put') {
      const worker = workers.get(workerNameFrom(call)!);
      if (!worker) return fail('Worker not found');
      worker.secrets.set(c!, (options.input ?? '').trim());
      return ok('Success');
    }
    if (a === 'kv' && b === 'namespace' && c === 'list') return ok(JSON.stringify([...kv].map(([title, id]) => ({ id, title }))));
    if (a === 'kv' && b === 'namespace' && c === 'create') {
      const id = randomUUID().replace(/-/g, '');
      kv.set(args[3]!, id);
      return ok(`{ "binding": "X", "id": "${id}" }`);
    }
    if (a === 'r2' && b === 'bucket') { if (buckets.has(args[3]!)) return fail('already exists [code: 10004]'); buckets.add(args[3]!); return ok('Created'); }
    if (a === 'queues' && b === 'create') { if (queues.has(c!)) return fail('already exists [code: 11009]'); queues.add(c!); return ok('Created'); }
    return fail(`comando no previsto: ${args.join(' ')}`);
  };

  return {
    runWrangler, calls, databases, workers, kv, buckets, queues, failOn, clearFailures,
    /** Filas de una consulta directa a la base (para comprobar el estado). */
    rows: (name: string, sql: string): any[] => databases.get(name)!.sqlite.prepare(sql).all(),
    /** Alta del organizador simulada: la base pasa a tener cuentas. */
    addOwner: (name: string, email = 'organiza@example.com') => {
      const db = databases.get(name)!;
      db.sqlite.prepare("INSERT INTO space (id, name, created_at) VALUES (1, 'Equipo', 1)").run();
      db.sqlite.prepare("INSERT INTO members (id, email, role, can_publish, status, joined_at) VALUES ('m1', ?, 'owner', 1, 'active', 1)").run(email);
      db.sqlite.prepare("INSERT INTO member_credentials (member_id, verifier, updated_at) VALUES ('m1', 'v', 1)").run();
    },
    /** Todo lo que se mandó por la entrada estándar de Wrangler (valores de secretos). */
    inputs: () => calls.map((call) => call.input).filter((value): value is string => !!value),
    kinds: () => calls.map((call) => call.args.slice(0, 2).join(' ')),
  };
}

export type FakeCloudflare = ReturnType<typeof createFakeCloudflare>;
