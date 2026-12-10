/**
 * Detección, eliminación segura y orquestación de espacios en la cuenta de Cloudflare
 * (space-discovery.cjs, space-cleanup.cjs, space-lifecycle.cjs) contra un Cloudflare simulado.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CF_ACCOUNT, createFakeCloudflare, type Call, type FakeCloudflare } from './helpers/fake-cloudflare.js';
import { realRelease, writeFakeRepo } from './helpers/fake-repo.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const { provisionSpace }: any = load('../../desktop/src/space-provisioner.cjs');
const { createSpaceDiscovery, createSpaceProbe }: any = load('../../desktop/src/space-discovery.cjs');
const { createSpaceCleanup }: any = load('../../desktop/src/space-cleanup.cjs');
const { createSpaceLifecycle }: any = load('../../desktop/src/space-lifecycle.cjs');
const { SpaceError }: any = load('../../desktop/src/space-project.cjs');
const { COUNT_ACCOUNTS_SQL }: any = load('../../desktop/src/space-meta.cjs');

const ME = 'organiza@example.com';
const OTHER = 'otra@example.com';
let root: string;
let repoRoot: string;
let spacesRoot: string;
let cloud: FakeCloudflare;
let counter = 0;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-lifecycle-'));
  repoRoot = path.join(root, 'repo');
  spacesRoot = path.join(root, 'spaces');
  writeFakeRepo(repoRoot);
  cloud = createFakeCloudflare();
  counter = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const isCall = (...prefix: string[]) => (call: Call) => prefix.every((part, index) => call.args[index] === part);
const isSecret = (name: string) => (call: Call) => call.args[0] === 'secret' && call.args[1] === 'put' && call.args[2] === name;
const isMetaInsert = (call: Call) => call.args[1] === 'execute' && (call.args.at(-1) ?? '').startsWith('INSERT OR IGNORE INTO gtm_agent_space_meta');

/** Crea un espacio a medias (si falla en `failAt`) o completo (`complete`) en la cuenta simulada. */
async function makeSpace({ name = 'Equipo', email = ME, failAt, complete = false }: { name?: string; email?: string; failAt?: (call: Call) => boolean; complete?: boolean } = {}) {
  counter += 1;
  const salt = counter.toString(16).padStart(8, '0');
  if (failAt) cloud.failOn(failAt);
  const input = { name, accountId: CF_ACCOUNT, ownerEmail: email };
  const run = () => provisionSpace({
    input, repoRoot, spacesRoot, runWrangler: cloud.runWrangler, randomSalt: () => salt,
    newSpaceId: () => `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    verifySdk: async () => true,
  });
  let result: any = null;
  const resourceName = `gtm-agent-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${salt}`;
  try { result = await run(); } catch (error) { expect((error as any).interrupted).toBe(true); }
  if (complete) cloud.addOwner(resourceName, email);
  return { resourceName, result };
}

const versionProbe = (workerVersion: number | null) => async () => (workerVersion === null ? null : { workerVersion, schemaVersion: 7, appliedSchemaVersion: 7, state: 'ready', bootstrapped: true });
const discovery = (probe = versionProbe(realRelease().workerVersion)) => createSpaceDiscovery({ repoRoot, spacesRoot, runWrangler: cloud.runWrangler, probe });
const detect = (options: { listedOrigins?: string[]; email?: string; probe?: any } = {}) =>
  discovery(options.probe).detect({ accountId: CF_ACCOUNT, email: options.email ?? ME, listedOrigins: options.listedOrigins ?? [] });

describe('detección en la cuenta de Cloudflare', () => {
  it('no encuentra nada en una cuenta vacía ni en bases ajenas a GTM Tracking Agent', async () => {
    cloud.databases.set('mi-base', { uuid: 'x'.repeat(36), sqlite: null });
    await cloud.runWrangler(['d1', 'create', 'gtm-agent-raro-12345678'], { accountId: CF_ACCOUNT });
    await expect(detect()).resolves.toEqual({ ok: true, spaces: [], foreignComplete: 0, foreignPartial: 0 });
  });

  it('un espacio completo propio se reconoce por la marca y dice si está al día', async () => {
    const { resourceName, result } = await makeSpace({ name: 'Equipo', complete: true });
    const current = await detect();
    expect(current.spaces).toEqual([expect.objectContaining({
      resourceName, kind: 'own_complete', name: 'Equipo', workerUrl: result.workerUrl, outdated: false, updateState: 'current',
    })]);

    const behind = await detect({ probe: versionProbe(realRelease().workerVersion - 1) });
    expect(behind.spaces[0]).toMatchObject({ kind: 'own_complete', outdated: true, updateState: 'update_available' });
    // Sin respuesta del Worker, se usa la versión que anotó la creación.
    expect((await detect({ probe: versionProbe(null) })).spaces[0]).toMatchObject({ workerVersion: realRelease().workerVersion, outdated: false });
  });

  it('también es propio si el directorio de cuentas lo lista para esta persona', async () => {
    const { result } = await makeSpace({ email: OTHER, complete: true });
    expect((await detect()).spaces).toEqual([]);
    const listed = await detect({ listedOrigins: [result.workerUrl, 'https://no-es-un-espacio.example.com'] });
    expect(listed.spaces).toEqual([expect.objectContaining({ kind: 'own_complete', workerUrl: result.workerUrl })]);
  });

  it('un espacio completo de otra persona solo se cuenta: sin nombre ni dirección', async () => {
    await makeSpace({ name: 'Secreto ajeno', email: OTHER, complete: true });
    const found = await detect();
    expect(found).toEqual({ ok: true, spaces: [], foreignComplete: 1, foreignPartial: 0 });
    expect(JSON.stringify(found)).not.toMatch(/Secreto|workers\.dev|gtm-agent-/);
  });

  it.each([
    ['aplicar las migraciones', isCall('d1', 'migrations'), 'database_created'],
    ['escribir la marca', isMetaInsert, 'migrations_applied'],
    ['publicar el Worker', isCall('deploy'), 'meta_written'],
    ['crear PASSWORD_PEPPER', isSecret('PASSWORD_PEPPER'), 'worker_deployed'],
    ['crear SETUP_SECRET', isSecret('SETUP_SECRET'), 'worker_deployed'],
  ])('una creación interrumpida al %s se ofrece para retomar', async (_label, failAt, step) => {
    const { resourceName } = await makeSpace({ name: 'Parcial', failAt });
    expect((await detect()).spaces).toEqual([expect.objectContaining({ resourceName, kind: 'own_partial', name: 'Parcial', step })]);
  });

  it('una creación interrumpida de otra persona no se muestra ni se ofrece', async () => {
    await makeSpace({ email: OTHER, failAt: isCall('deploy') });
    expect(await detect()).toEqual({ ok: true, spaces: [], foreignComplete: 0, foreignPartial: 1 });
  });

  it('mezcla propios, a medias y ajenos en la misma cuenta', async () => {
    await makeSpace({ name: 'Uno', complete: true });
    await makeSpace({ name: 'Dos', failAt: isCall('deploy') });
    await makeSpace({ name: 'Tres', email: OTHER, complete: true });
    const found = await detect();
    expect(found.spaces.map((item: any) => `${item.kind}:${item.name}`).sort()).toEqual(['own_complete:Uno', 'own_partial:Dos']);
    expect(found.foreignComplete).toBe(1);
  });

  it('con una cuenta de Cloudflare que no es la de la sesión, no consulta nada más', async () => {
    await expect(discovery().detect({ accountId: 'b'.repeat(32), email: ME })).rejects.toMatchObject({ code: 'cloudflare_account_unavailable' });
    expect(cloud.calls.filter((call) => call.args[0] !== 'whoami')).toEqual([]);
  });

  it('la ruta pública solo se acepta si responde con la marca de GTM Tracking Agent', async () => {
    const probe = createSpaceProbe({ fetchImpl: async () => new Response(JSON.stringify({ marker: 'otra-cosa', workerVersion: 3 })) });
    await expect(probe('https://gtm-agent-x-1a2b3c4d.cuenta.workers.dev')).resolves.toBeNull();
    const good = createSpaceProbe({ fetchImpl: async (url: string) => new Response(JSON.stringify({ marker: 'gtm-agent-space', workerVersion: 3, schemaVersion: 7, appliedSchemaVersion: 7, state: 'ready', bootstrapped: true, url })) });
    await expect(good('https://gtm-agent-x-1a2b3c4d.cuenta.workers.dev')).resolves.toMatchObject({ workerVersion: 3, bootstrapped: true });
    await expect(good('http://127.0.0.1:8787')).resolves.toBeNull();
  });
});

describe('eliminar una creación a medias', () => {
  const cleanup = () => createSpaceCleanup({ spacesRoot, runWrangler: cloud.runWrangler });
  const remove = (resourceName: string, overrides: Record<string, unknown> = {}) =>
    cleanup().deleteIncomplete({ accountId: CF_ACCOUNT, resourceName, confirmName: resourceName, email: ME, ...overrides });
  const deletions = () => cloud.calls.filter((call) => call.args[0] === 'delete' || (call.args[0] === 'd1' && call.args[1] === 'delete'));

  it('borra solo la base y el Worker de esa creación, y deja constancia local', async () => {
    const keep = await makeSpace({ name: 'Completo', complete: true });
    const partial = await makeSpace({ name: 'Parcial', failAt: isSecret('SETUP_SECRET') });
    cloud.workers.set('gtm-agent-ajeno-99999999', { url: 'https://x', secrets: new Map(), deployments: [], deployedFrom: null });
    cloud.databases.set('gtm-agent-ajeno-99999999', { uuid: 'q'.repeat(36), sqlite: null });
    expect(cloud.workers.has(partial.resourceName)).toBe(true);

    await expect(remove(partial.resourceName)).resolves.toEqual({ ok: true });
    expect(cloud.databases.has(partial.resourceName)).toBe(false);
    expect(cloud.workers.has(partial.resourceName)).toBe(false);
    // Nada más.
    expect([...cloud.databases.keys()].sort()).toEqual([keep.resourceName, 'gtm-agent-ajeno-99999999'].sort());
    expect([...cloud.workers.keys()].sort()).toEqual([keep.resourceName, 'gtm-agent-ajeno-99999999'].sort());
    expect(deletions().map((call) => call.args.find((arg) => arg.startsWith('gtm-agent-')))).toEqual([partial.resourceName, partial.resourceName]);
    // El registro local queda como borrado y sin el código copiado.
    const folders = readdirSync(spacesRoot).map((name) => path.join(spacesRoot, name)).filter((folder) => JSON.parse(readFileSync(path.join(folder, 'recovery.json'), 'utf8')).databaseName === partial.resourceName);
    expect(JSON.parse(readFileSync(path.join(folders[0]!, 'recovery.json'), 'utf8'))).toMatchObject({ status: 'deleted' });
    expect(existsSync(path.join(folders[0]!, 'worker'))).toBe(false);
  });

  it('borra una creación que ni llegó a publicar el Worker', async () => {
    const partial = await makeSpace({ failAt: isCall('deploy') });
    await expect(remove(partial.resourceName)).resolves.toEqual({ ok: true });
    expect(cloud.databases.size).toBe(0);
  });

  it('exige confirmar el nombre exacto antes de tocar Cloudflare', async () => {
    const partial = await makeSpace({ failAt: isCall('deploy') });
    cloud.calls.length = 0;
    await expect(remove(partial.resourceName, { confirmName: 'otro' })).rejects.toMatchObject({ code: 'confirmation_required' });
    await expect(remove(partial.resourceName, { confirmName: undefined })).rejects.toMatchObject({ code: 'confirmation_required' });
    expect(cloud.calls).toEqual([]);
  });

  it('nunca borra un espacio con cuentas, aunque lo pida la persona', async () => {
    const live = await makeSpace({ name: 'Vivo', complete: true });
    cloud.calls.length = 0;
    await expect(remove(live.resourceName)).rejects.toMatchObject({ code: 'space_in_use' });
    expect(deletions()).toEqual([]);
    expect(cloud.databases.has(live.resourceName)).toBe(true);
    expect(cloud.workers.has(live.resourceName)).toBe(true);
  });

  it('nunca borra algo de otra persona ni lo que no tiene la marca de GTM Tracking Agent', async () => {
    const foreign = await makeSpace({ name: 'Ajeno', email: OTHER, failAt: isCall('deploy') });
    cloud.databases.set('gtm-agent-sinmarca-12345678', { uuid: 'k'.repeat(36), sqlite: new (load('node:sqlite').DatabaseSync)(':memory:') });
    cloud.databases.set('base-normal', { uuid: 'j'.repeat(36), sqlite: null });
    cloud.calls.length = 0;
    await expect(remove(foreign.resourceName)).rejects.toMatchObject({ code: 'not_yours' });
    await expect(remove('gtm-agent-sinmarca-12345678')).rejects.toMatchObject({ code: 'not_yours' });
    await expect(remove('base-normal')).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(remove('gtm-agent-no-existe-abcdef12')).rejects.toMatchObject({ code: 'not_found' });
    expect(deletions()).toEqual([]);
  });

  it('un registro local que dice «listo» frena el borrado', async () => {
    const partial = await makeSpace({ failAt: isCall('deploy') });
    for (const folder of readdirSync(spacesRoot)) {
      const file = path.join(spacesRoot, folder, 'recovery.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), status: 'ready' }));
    }
    await expect(remove(partial.resourceName)).rejects.toMatchObject({ code: 'space_in_use' });
    expect(deletions()).toEqual([]);
  });

  it('si el alta termina mientras se confirma, la última comprobación frena el borrado', async () => {
    const partial = await makeSpace({ failAt: isCall('deploy') });
    let counts = 0;
    const racing = async (args: string[], options: any) => {
      if (args[1] === 'execute' && args.at(-1) === COUNT_ACCOUNTS_SQL && ++counts === 2) cloud.addOwner(partial.resourceName);
      return cloud.runWrangler(args, options);
    };
    const result = createSpaceCleanup({ spacesRoot, runWrangler: racing }).deleteIncomplete({
      accountId: CF_ACCOUNT, resourceName: partial.resourceName, confirmName: partial.resourceName, email: ME,
    });
    await expect(result).rejects.toMatchObject({ code: 'space_in_use' });
    expect(deletions()).toEqual([]);
  });

  it('si Cloudflare rechaza borrar el Worker, no toca la base', async () => {
    const partial = await makeSpace({ failAt: isSecret('SETUP_SECRET') });
    cloud.failOn((call) => call.args[0] === 'delete', { message: 'permission denied' });
    await expect(remove(partial.resourceName)).rejects.toMatchObject({ code: 'delete_failed' });
    expect(cloud.databases.has(partial.resourceName)).toBe(true);
  });
});

describe('orquestación del ciclo de vida', () => {
  const account = { accountId: 'identidad-1', email: ME, displayName: 'Organiza', dirKey: 'k'.repeat(43), spaceKey: (origin: string) => `clave:${origin}` };
  const found = (spaces: any[]) => ({ ok: true, spaces, foreignComplete: 0, foreignPartial: 0 });

  function build({ spaces = [] as any[], listed = [{ origin: 'https://gtm-agent-a-00000001.cuenta.workers.dev' }] as any[], login = async () => ({ ok: true, space: { key: 'k', workerUrl: 'https://gtm-agent-a-00000001.cuenta.workers.dev', name: 'A', role: 'owner' } }) as any } = {}) {
    const detectSpy = vi.fn(async () => found(spaces));
    const provision = vi.fn(async () => ({ workerUrl: 'https://gtm-agent-n-00000002.cuenta.workers.dev', setupSecret: 's'.repeat(43), workId: '00000002-Ab12Cd' }));
    const complete = vi.fn(async ({ name }: any) => ({ key: 'nuevo', workerUrl: 'https://gtm-agent-n-00000002.cuenta.workers.dev', name, role: 'owner' }));
    const deleteIncomplete = vi.fn(async () => ({ ok: true }));
    const identity = { requireUnlocked: () => account, registerInDirectory: vi.fn(async () => undefined) };
    const accounts = { lookup: vi.fn(async () => ({ ok: true, spaces: listed })) };
    const service = { login: vi.fn(login) };
    const lifecycle = createSpaceLifecycle({
      repoRoot, spacesRoot, runWrangler: cloud.runWrangler, identity, accounts, service, directory: {}, proofKeys: {}, client: {}, cloudflare: { deleteSetupSecret: vi.fn() },
      discovery: { detect: detectSpy }, cleanup: { deleteIncomplete }, provision, complete,
    });
    return { lifecycle, detectSpy, provision, complete, deleteIncomplete, identity, accounts, service };
  }
  const own = { resourceName: 'gtm-agent-a-00000001', kind: 'own_complete', name: 'A', workerUrl: 'https://gtm-agent-a-00000001.cuenta.workers.dev' };
  const partial = { resourceName: 'gtm-agent-p-00000003', kind: 'own_partial', name: 'Parcial', step: 'meta_written' };

  it('detectar usa el directorio de cuentas con la clave de la persona', async () => {
    const { lifecycle, detectSpy, accounts } = build({ spaces: [own] });
    await expect(lifecycle.detect({ accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: true, directoryAvailable: true, spaces: [own] });
    expect(accounts.lookup).toHaveBeenCalledWith({ email: ME, dirKey: account.dirKey });
    expect(detectSpy).toHaveBeenCalledWith({ accountId: CF_ACCOUNT, email: ME, listedOrigins: ['https://gtm-agent-a-00000001.cuenta.workers.dev'] });
    await expect(lifecycle.detect({ accountId: 'mal' })).resolves.toMatchObject({ ok: false, error: 'invalid_request' });
  });

  it('crear con nada encontrado provisiona un espacio nuevo y lo registra', async () => {
    const { lifecycle, provision, complete, identity } = build();
    const result = await lifecycle.create({ name: ' Mi espacio ', accountId: CF_ACCOUNT });
    expect(result).toMatchObject({ ok: true, space: { name: 'Mi espacio' } });
    expect(provision).toHaveBeenCalledWith(repoRoot, { name: 'Mi espacio', accountId: CF_ACCOUNT, ownerEmail: ME });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(identity.registerInDirectory).toHaveBeenCalledTimes(1);
  });

  it('si ya tiene un espacio completo no crea otro sin que lo pida a propósito', async () => {
    const { lifecycle, provision } = build({ spaces: [own] });
    await expect(lifecycle.create({ name: 'Otro', accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: false, error: 'space_exists', message: 'Ya tienes un espacio en esta cuenta.' });
    expect(provision).not.toHaveBeenCalled();
    await expect(lifecycle.create({ name: 'Otro', accountId: CF_ACCOUNT, allowAnother: true })).resolves.toMatchObject({ ok: true });
    expect(provision).toHaveBeenCalledTimes(1);
  });

  it('un espacio a medias no impide crear otro nuevo', async () => {
    const { lifecycle, provision } = build({ spaces: [partial] });
    await expect(lifecycle.create({ name: 'Nuevo', accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: true });
    expect(provision).toHaveBeenCalledWith(repoRoot, expect.not.objectContaining({ resume: expect.anything() }));
  });

  it('retomar usa el nombre del espacio a medias y solo vale para uno propio detectado', async () => {
    const { lifecycle, provision, complete } = build({ spaces: [partial] });
    await expect(lifecycle.create({ accountId: CF_ACCOUNT, name: '', resourceName: partial.resourceName })).resolves.toMatchObject({ ok: true });
    expect(provision).toHaveBeenCalledWith(repoRoot, { name: 'Parcial', accountId: CF_ACCOUNT, ownerEmail: ME, resume: { resourceName: partial.resourceName } });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ name: 'Parcial' }));
    await expect(lifecycle.create({ accountId: CF_ACCOUNT, name: '', resourceName: 'gtm-agent-x-00000009' })).resolves.toMatchObject({ ok: false, error: 'resume_not_found' });
  });

  it('una operación a la vez: crear, retomar y eliminar comparten el candado', async () => {
    const { lifecycle, provision } = build();
    let release: () => void = () => undefined;
    provision.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ workerUrl: 'https://gtm-agent-n-00000002.cuenta.workers.dev', setupSecret: 's'.repeat(43), workId: '00000002-Ab12Cd' }); }));
    const first = lifecycle.create({ name: 'Uno', accountId: CF_ACCOUNT });
    await vi.waitFor(() => expect(provision).toHaveBeenCalled());
    await expect(lifecycle.create({ name: 'Dos', accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: false, error: 'busy' });
    await expect(lifecycle.deleteIncomplete({ accountId: CF_ACCOUNT, resourceName: partial.resourceName, confirmName: partial.resourceName })).resolves.toMatchObject({ error: 'busy' });
    release();
    await expect(first).resolves.toMatchObject({ ok: true });
    await expect(lifecycle.create({ name: 'Tres', accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: true });
  });

  it('si no se puede revisar la cuenta, no crea nada', async () => {
    const { lifecycle, detectSpy, provision } = build();
    detectSpy.mockRejectedValueOnce(new SpaceError('cloudflare_failed'));
    await expect(lifecycle.create({ name: 'Uno', accountId: CF_ACCOUNT })).resolves.toMatchObject({ ok: false, error: 'detect_failed' });
    expect(provision).not.toHaveBeenCalled();
  });

  it('entrar a un espacio propio que ya existe inicia sesión con la clave de la cuenta', async () => {
    const { lifecycle, service, identity } = build({ spaces: [own] });
    await expect(lifecycle.connectExisting({ accountId: CF_ACCOUNT, resourceName: own.resourceName })).resolves.toMatchObject({ ok: true, space: { name: 'A' } });
    expect(service.login).toHaveBeenCalledWith('identidad-1', { workerUrl: own.workerUrl, email: ME, key: `clave:${own.workerUrl}` });
    expect(identity.registerInDirectory).toHaveBeenCalled();
    await expect(lifecycle.connectExisting({ accountId: CF_ACCOUNT, resourceName: 'gtm-agent-otro-00000005' })).resolves.toMatchObject({ ok: false, error: 'not_found' });
  });

  it('si el espacio rechaza el inicio de sesión, lo dice con una salida clara', async () => {
    const { lifecycle } = build({ spaces: [own], login: async () => ({ ok: false, error: 'invalid_credentials' }) });
    const result = await lifecycle.connectExisting({ accountId: CF_ACCOUNT, resourceName: own.resourceName });
    expect(result).toMatchObject({ ok: false, error: 'invalid_credentials' });
    expect(result.message).toContain('invitación');
  });

  it('eliminar envía el correo de la sesión y el nombre confirmado', async () => {
    const { lifecycle, deleteIncomplete } = build();
    await expect(lifecycle.deleteIncomplete({ accountId: CF_ACCOUNT, resourceName: partial.resourceName, confirmName: partial.resourceName })).resolves.toEqual({ ok: true });
    expect(deleteIncomplete).toHaveBeenCalledWith({ accountId: CF_ACCOUNT, resourceName: partial.resourceName, confirmName: partial.resourceName, email: ME });
  });

  it('un error del borrado llega como mensaje, no como excepción', async () => {
    const { lifecycle, deleteIncomplete } = build();
    deleteIncomplete.mockRejectedValueOnce(new SpaceError('space_in_use'));
    await expect(lifecycle.deleteIncomplete({ accountId: CF_ACCOUNT, resourceName: partial.resourceName, confirmName: partial.resourceName }))
      .resolves.toMatchObject({ ok: false, error: 'space_in_use', message: 'Este espacio ya tiene personas. No se puede eliminar.' });
  });
});
