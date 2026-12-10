/**
 * Creación reanudable de espacios (apps/desktop/src/space-provisioner.cjs) contra un
 * Cloudflare simulado: marca de GTM Tracking Agent, nombres, reanudación en cada paso, secretos que
 * no se regeneran y versión final.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CF_ACCOUNT, createFakeCloudflare, type Call, type FakeCloudflare } from './helpers/fake-cloudflare.js';
import { realRelease, writeFakeRepo } from './helpers/fake-repo.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const { provisionSpace }: any = load('../../desktop/src/space-provisioner.cjs');
const { ownerEmailHash }: any = load('../../desktop/src/space-meta.cjs');
const { provisionMessage }: any = load('../../desktop/src/space-provision-runner.cjs');

const EMAIL = 'organiza@example.com';
let root: string;
let repoRoot: string;
let spacesRoot: string;
let cloud: FakeCloudflare;
let salts: string[];
// El Worker publicado sirve el SDK (sin red: se comprueba contra lo que pasa en Cloudflare, no con fetch).
let sdkServed: boolean;
const verifySdk = vi.fn(async (_input: { workerUrl: string; bundle: { version: string } }) => sdkServed);

beforeEach(() => {
  sdkServed = true;
  verifySdk.mockClear();
  root = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-provision-'));
  repoRoot = path.join(root, 'repo');
  spacesRoot = path.join(root, 'spaces');
  writeFakeRepo(repoRoot);
  cloud = createFakeCloudflare();
  salts = ['1a2b3c4d'];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const provision = (input: Record<string, unknown> = {}) => provisionSpace({
  input: { name: 'Mi equipo', accountId: CF_ACCOUNT, ownerEmail: EMAIL, ...input },
  repoRoot, spacesRoot, runWrangler: cloud.runWrangler,
  randomSalt: () => salts.shift() ?? 'ffffffff', newSpaceId: () => '9f0c3c2e-6a52-4f4e-9d0d-8a3f1f2b7c11', verifySdk,
});

const isCall = (...prefix: string[]) => (call: Call) => prefix.every((part, index) => call.args[index] === part);
const isMetaInsert = (call: Call) => call.args[1] === 'execute' && (call.args.at(-1) ?? '').startsWith('INSERT OR IGNORE INTO gtm_agent_space_meta');
const isSecret = (name: string) => (call: Call) => call.args[0] === 'secret' && call.args[1] === 'put' && call.args[2] === name;
const meta = (name: string) => cloud.rows(name, 'SELECT * FROM gtm_agent_space_meta')[0];
const recoveries = () => readdirSync(spacesRoot).map((folder) => JSON.parse(readFileSync(path.join(spacesRoot, folder, 'recovery.json'), 'utf8')));

describe('creación de un espacio', () => {
  it('crea la base, aplica las migraciones, escribe la marca, publica y deja el alta lista', async () => {
    const result = await provision();
    expect(result).toMatchObject({ workerUrl: 'https://gtm-agent-mi-equipo-1a2b3c4d.cuenta.workers.dev', resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' });
    expect(result.workId).toMatch(/^1a2b3c4d-[A-Za-z0-9]{6}$/);
    expect(result.setupSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const release = realRelease();
    const row = meta('gtm-agent-mi-equipo-1a2b3c4d');
    expect(row).toMatchObject({
      marker: 'gtm-agent-space', space_id: '9f0c3c2e-6a52-4f4e-9d0d-8a3f1f2b7c11', name: 'Mi equipo', worker_name: 'gtm-agent-mi-equipo-1a2b3c4d',
      worker_url: result.workerUrl, worker_version: release.workerVersion, schema_version: release.schemaVersion,
      state: 'awaiting_setup', step: 'bootstrap_pending',
    });
    // Nunca el correo: solo el hash con el identificador del espacio como sal.
    expect(row.owner_email_hash).toBe(ownerEmailHash(row.space_id, EMAIL));
    expect(JSON.stringify(row)).not.toContain(EMAIL);

    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    expect([...worker.secrets.keys()].sort()).toEqual(['PASSWORD_PEPPER', 'SETUP_SECRET']);
    expect(worker.secrets.get('SETUP_SECRET')).toBe(result.setupSecret);
    expect(recoveries()).toEqual([expect.objectContaining({ status: 'bootstrap_pending', step: 'bootstrap_pending', workerUrl: result.workerUrl, spaceId: row.space_id })]);
  });

  it('los secretos viajan solo por la entrada de Wrangler, nunca por argumentos ni en el registro local', async () => {
    const result = await provision();
    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    const values = [...worker.secrets.values()];
    expect(values).toHaveLength(2);
    for (const call of cloud.calls) for (const value of values) expect(call.args.join(' ')).not.toContain(value);
    const recovery = JSON.stringify(recoveries());
    for (const value of values) expect(recovery).not.toContain(value);
    expect(result.setupSecret).toBe(worker.secrets.get('SETUP_SECRET'));
  });

  it('el código y el wrangler.toml publicados salen de la plantilla y del manifiesto', async () => {
    await provision();
    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    const toml = readFileSync(path.join(worker.deployedFrom!, 'wrangler.toml'), 'utf8');
    expect(toml).toContain('name = "gtm-agent-mi-equipo-1a2b3c4d"');
    expect(toml).toContain('binding = "DB"');
    expect(toml).toContain(`database_id = "${cloud.databases.get('gtm-agent-mi-equipo-1a2b3c4d')!.uuid}"`);
    expect(readdirSync(path.join(worker.deployedFrom!, 'src')).sort()).toEqual(['index.ts', 'release.json']);
  });

  it('el Worker sirve el SDK de la app desde su propia cuenta: archivos, manifiesto y cabeceras en public/, y anota la versión', async () => {
    const result = await provision();
    const project = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!.deployedFrom!;
    const toml = readFileSync(path.join(project, 'wrangler.toml'), 'utf8');
    expect(toml).toContain('[assets]\ndirectory = "./public"\nrun_worker_first = false');

    const directory = path.join(project, 'public', 'sdk', 'v1');
    expect(readdirSync(directory).sort()).toEqual(['sdk-manifest.json', 'tracker-qa.js', 'tracking-sdk.js']);
    const manifestJson = readFileSync(path.join(directory, 'sdk-manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestJson);
    expect(manifest.files.map((file: { name: string }) => file.name).sort()).toEqual(['tracker-qa.js', 'tracking-sdk.js']);
    for (const file of manifest.files) {
      const content = readFileSync(path.join(directory, file.name));
      expect(createHash('sha256').update(content).digest('hex')).toBe(file.sha256);
      expect(content.length).toBe(file.bytes);
      expect(content.toString('utf8').startsWith(`/*! gtm-agent-tracking-sdk ${manifest.version} ${file.name} */\n`)).toBe(true);
    }
    // Lo que dejó una construcción local no se publica, y las cabeceras viajan con el Worker.
    expect(readFileSync(path.join(directory, 'tracking-sdk.js'), 'utf8')).not.toContain('construcción local vieja');
    expect(readFileSync(path.join(project, 'public', '_headers'), 'utf8')).toContain('Access-Control-Allow-Origin: *');

    expect(verifySdk).toHaveBeenCalledWith(expect.objectContaining({ workerUrl: result.workerUrl }));
    expect(cloud.rows('gtm-agent-mi-equipo-1a2b3c4d', 'SELECT version, source, manifest_sha256 FROM gtm_agent_sdk_install')).toEqual([
      { version: manifest.version, source: 'bundled', manifest_sha256: createHash('sha256').update(manifestJson).digest('hex') },
    ]);
  });

  it('si el Worker no sirve el SDK, la creación queda interrumpida y no anota ninguna versión; retomarla lo corrige', async () => {
    sdkServed = false;
    await expect(provision()).rejects.toMatchObject({ code: 'sdk_not_served', interrupted: true });
    expect(cloud.rows('gtm-agent-mi-equipo-1a2b3c4d', 'SELECT * FROM gtm_agent_sdk_install')).toEqual([]);

    sdkServed = true;
    await provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } });
    expect(cloud.rows('gtm-agent-mi-equipo-1a2b3c4d', 'SELECT version FROM gtm_agent_sdk_install')).toHaveLength(1);
  });

  it('nada encontrado en la cuenta: el primer nombre libre', async () => {
    cloud.databases.set('otra-cosa', { uuid: 'x'.repeat(36), sqlite: null });
    await provision();
    expect([...cloud.databases.keys()].sort()).toEqual(['gtm-agent-mi-equipo-1a2b3c4d', 'otra-cosa']);
  });

  it('colisión de nombre: no pisa una base ni un Worker que ya existen', async () => {
    salts = ['1a2b3c4d', '2b3c4d5e', '3c4d5e6f'];
    // Una base de otra persona con el primer nombre y un Worker sin base con el segundo.
    cloud.databases.set('gtm-agent-mi-equipo-1a2b3c4d', { uuid: 'y'.repeat(36), sqlite: null });
    cloud.workers.set('gtm-agent-mi-equipo-2b3c4d5e', { url: 'https://x', secrets: new Map(), deployments: [], deployedFrom: null });
    const result = await provision();
    expect(result.resourceName).toBe('gtm-agent-mi-equipo-3c4d5e6f');
    expect(cloud.databases.get('gtm-agent-mi-equipo-1a2b3c4d')!.uuid).toBe('y'.repeat(36));
    expect(cloud.workers.get('gtm-agent-mi-equipo-2b3c4d5e')!.deployments).toEqual([]);
  });

  it('si ningún nombre queda libre tras varios intentos, falla sin crear nada', async () => {
    salts = Array(5).fill('1a2b3c4d');
    cloud.databases.set('gtm-agent-mi-equipo-1a2b3c4d', { uuid: 'y'.repeat(36), sqlite: null });
    await expect(provision()).rejects.toMatchObject({ code: 'name_collision' });
    expect(cloud.calls.some((call) => call.args[1] === 'create')).toBe(false);
  });

  it('cuenta equivocada: no toca nada', async () => {
    await expect(provision({ accountId: 'b'.repeat(32) })).rejects.toMatchObject({ code: 'cloudflare_account_unavailable' });
    expect(cloud.calls.filter((call) => call.args[0] !== 'whoami')).toEqual([]);
  });

  it('valida la solicitud antes de llamar a Cloudflare', async () => {
    await expect(provision({ name: '' })).rejects.toMatchObject({ code: 'invalid_name' });
    await expect(provision({ accountId: 'zzz' })).rejects.toMatchObject({ code: 'invalid_account' });
    await expect(provision({ ownerEmail: 'no-es-correo' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(provision({ resume: { resourceName: 'no-gtm-agent' } })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(cloud.calls).toEqual([]);
  });
});

describe('retomar en cualquier paso', () => {
  const STEPS: Array<[string, (call: Call) => boolean]> = [
    ['crear la base', isCall('d1', 'create')],
    ['aplicar las migraciones', isCall('d1', 'migrations')],
    ['escribir la marca', isMetaInsert],
    ['publicar el Worker', isCall('deploy')],
    ['crear PASSWORD_PEPPER', isSecret('PASSWORD_PEPPER')],
    ['crear SETUP_SECRET', isSecret('SETUP_SECRET')],
  ];

  it.each(STEPS)('interrumpido al %s: retomar termina sin duplicar nada', async (_label, match) => {
    cloud.failOn(match);
    const failure = await provision().catch((error: Error & { interrupted?: boolean }) => error);
    expect(failure).toMatchObject({ interrupted: true });
    expect(recoveries()).toEqual([expect.objectContaining({ status: 'interrupted' })]);
    const pepperBefore = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')?.secrets.get('PASSWORD_PEPPER');

    const result = await provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } });
    expect(result.workerUrl).toBe('https://gtm-agent-mi-equipo-1a2b3c4d.cuenta.workers.dev');
    expect(cloud.databases.size).toBe(1);
    expect(cloud.workers.size).toBe(1);
    const release = realRelease();
    expect(meta('gtm-agent-mi-equipo-1a2b3c4d')).toMatchObject({ state: 'awaiting_setup', step: 'bootstrap_pending', schema_version: release.schemaVersion });
    expect(cloud.rows('gtm-agent-mi-equipo-1a2b3c4d', 'SELECT count(*) AS n FROM gtm_agent_space_meta')[0].n).toBe(1);
    expect(cloud.rows('gtm-agent-mi-equipo-1a2b3c4d', 'SELECT count(*) AS n FROM d1_migrations')[0].n).toBe(readdirSync(path.join(repoRoot, 'apps', 'cloudflare', 'migrations')).length);
    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    expect([...worker.secrets.keys()].sort()).toEqual(['PASSWORD_PEPPER', 'SETUP_SECRET']);
    // La pimienta que ya existía no se cambia.
    if (pepperBefore) expect(worker.secrets.get('PASSWORD_PEPPER')).toBe(pepperBefore);
    expect(recoveries()).toEqual([expect.objectContaining({ status: 'bootstrap_pending', step: 'bootstrap_pending' })]);
  });

  it('retomar repetido no repite pasos que ya están hechos en Cloudflare', async () => {
    await provision();
    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    const pepper = worker.secrets.get('PASSWORD_PEPPER');
    cloud.calls.length = 0;
    await provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } });
    expect(cloud.calls.some((call) => call.args[0] === 'd1' && call.args[1] === 'create')).toBe(false);
    expect(cloud.calls.some(isSecret('PASSWORD_PEPPER'))).toBe(false);
    expect(worker.secrets.get('PASSWORD_PEPPER')).toBe(pepper);
    expect(cloud.databases.size).toBe(1);
  });

  it('retomar termina en la última versión del Worker y del esquema aunque se interrumpió con otra', async () => {
    const old = { ...realRelease(), workerVersion: 2 };
    writeFakeRepo(repoRoot, { release: old });
    cloud.failOn(isCall('deploy'));
    await expect(provision()).rejects.toMatchObject({ interrupted: true });
    expect(meta('gtm-agent-mi-equipo-1a2b3c4d')).toMatchObject({ worker_version: 2 });

    // Mientras tanto la aplicación se actualizó.
    writeFakeRepo(repoRoot, { release: { ...realRelease(), workerVersion: 9 } });
    await provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } });
    expect(meta('gtm-agent-mi-equipo-1a2b3c4d')).toMatchObject({ worker_version: 9, step: 'bootstrap_pending' });
    const deployed = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!.deployedFrom!;
    expect(readFileSync(path.join(deployed, 'src', 'index.ts'), 'utf8')).toContain('version: 9');
  });

  it('sin la carpeta de este equipo, retoma por la marca de la base si el espacio es suyo', async () => {
    cloud.failOn(isCall('deploy'));
    await expect(provision()).rejects.toMatchObject({ interrupted: true });
    rmSync(spacesRoot, { recursive: true, force: true });
    const result = await provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } });
    expect(result.workerUrl).toContain('gtm-agent-mi-equipo-1a2b3c4d');
    expect(meta('gtm-agent-mi-equipo-1a2b3c4d')).toMatchObject({ space_id: '9f0c3c2e-6a52-4f4e-9d0d-8a3f1f2b7c11', step: 'bootstrap_pending' });
  });

  it('no retoma el espacio de otra persona, ni uno sin marca que este equipo no creó', async () => {
    cloud.failOn(isCall('deploy'));
    await expect(provision()).rejects.toMatchObject({ interrupted: true });
    cloud.calls.length = 0;
    await expect(provision({ ownerEmail: 'otra@example.com', resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } })).rejects.toMatchObject({ code: 'not_yours' });
    expect(cloud.calls.some((call) => call.args[0] === 'deploy' || call.args[0] === 'secret')).toBe(false);

    cloud.databases.set('gtm-agent-ajeno-aaaaaaaa', { uuid: 'z'.repeat(36), sqlite: new (load('node:sqlite').DatabaseSync)(':memory:') });
    await expect(provision({ resume: { resourceName: 'gtm-agent-ajeno-aaaaaaaa' } })).rejects.toMatchObject({ code: 'not_yours' });
    await expect(provision({ resume: { resourceName: 'gtm-agent-nada-bbbbbbbb' } })).rejects.toMatchObject({ code: 'resume_not_found' });
  });

  it('un espacio que ya tiene cuentas no se retoma ni se le regenera ningún secreto', async () => {
    await provision();
    cloud.addOwner('gtm-agent-mi-equipo-1a2b3c4d');
    const worker = cloud.workers.get('gtm-agent-mi-equipo-1a2b3c4d')!;
    const before = new Map(worker.secrets);
    cloud.calls.length = 0;
    await expect(provision({ resume: { resourceName: 'gtm-agent-mi-equipo-1a2b3c4d' } })).rejects.toMatchObject({ code: 'space_already_ready' });
    expect(cloud.calls.some((call) => call.args[0] === 'secret' || call.args[0] === 'deploy')).toBe(false);
    expect(worker.secrets).toEqual(before);
    // El registro local no se marca como interrumpido.
    expect(recoveries()).toEqual([expect.objectContaining({ status: 'bootstrap_pending' })]);
  });
});

describe('mensajes para la persona', () => {
  it('traduce los códigos del proceso de creación', () => {
    expect(provisionMessage('not_yours: x')).toContain('invitación');
    expect(provisionMessage('interrupted: No se terminó de crear el espacio. Puedes retomarlo o eliminarlo.')).toContain('retomarlo');
    expect(provisionMessage('')).toBe('No se pudo crear el espacio en Cloudflare.');
    expect(provisionMessage('cloudflare_failed: cloudflare_failed')).toBe('No se pudo crear el espacio en Cloudflare.');
  });
});

