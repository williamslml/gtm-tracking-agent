import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, keyFor, ORIGIN, OWNER_KEY, SETUP_SECRET, type TestSpace } from './testing/space.js';

const load = createRequire(import.meta.url);
const { completeSpaceProvisioning } = load('../../desktop/src/complete-space-provisioning.cjs');
const { SPACE_OPERATIONS } = load('../../desktop/src/space-service.cjs');
const { parseResetLink } = load('../../desktop/src/space-url.cjs');
const GUEST_KEY = keyFor('a@example.com');

let space: TestSpace;
const folders: string[] = [];
beforeEach(() => { space = createTestSpace(); });
afterEach(() => {
  space.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function provisioned(accountId: string, extra: Record<string, string> = {}) {
  const spacesRoot = mkdtempSync(join(tmpdir(), 'gtm-agent-spaces-'));
  folders.push(spacesRoot);
  const workId = 'abcdef01-Ab12Cd';
  mkdirSync(join(spacesRoot, workId, 'worker'), { recursive: true });
  const recoveryFile = join(spacesRoot, workId, 'recovery.json');
  writeFileSync(recoveryFile, JSON.stringify({ accountId, workerUrl: ORIGIN, status: 'bootstrap_pending', ...extra }));
  return { spacesRoot, pending: { workId, workerUrl: ORIGIN, setupSecret: SETUP_SECRET }, status: () => JSON.parse(readFileSync(recoveryFile, 'utf8')).status };
}

describe('escritorio contra el Worker', () => {
  it('termina la provisión aunque el servicio tarde en estar disponible', async () => {
    const accountId = 'a'.repeat(32);
    const setup = provisioned(accountId);
    const owner = space.device('uid-owner');
    space.env.SETUP_SECRET = undefined;
    let attempts = 0;
    const client = { request: (input: { path: string }) => {
      // Solo cuentan los intentos de alta; después se guarda la ubicación del espacio.
      if (input.path === '/v1/bootstrap' && ++attempts === 2) space.env.SETUP_SECRET = SETUP_SECRET;
      return owner.client.request(input);
    } };
    const deleted: string[] = [];
    const reference = await completeSpaceProvisioning({
      ...setup, identity: { accountId: owner.uid, email: 'organiza@example.com' }, spaceKey: OWNER_KEY, name: ' Equipo ', accountId,
      proofKeys: owner.proofKeys, client, directory: owner.directory, retryDelays: [0, 0],
      deleteSetupSecret: async (project: string) => { deleted.push(project); },
    });
    expect(attempts).toBe(2);
    expect(reference).toMatchObject({ name: 'Equipo', role: 'owner', workerUrl: ORIGIN });
    expect(owner.service.list(owner.uid)).toHaveLength(1);
    expect(deleted).toHaveLength(1);
    expect(setup.status()).toBe('ready');
  });

  it('al terminar la provisión, el espacio guarda dónde vive en Cloudflare para actualizarlo desde otro computador', async () => {
    const accountId = 'a'.repeat(32);
    const location = { workerName: 'gtm-agent-test', databaseName: 'gtm-agent-test', databaseId: '11111111-2222-4333-8444-555555555555' };
    const setup = provisioned(accountId, location);
    const owner = space.device('uid-owner');
    await completeSpaceProvisioning({
      ...setup, identity: { accountId: owner.uid, email: 'organiza@example.com' }, spaceKey: OWNER_KEY, name: 'Equipo', accountId,
      proofKeys: owner.proofKeys, client: owner.client, directory: owner.directory, retryDelays: [],
      deleteSetupSecret: async () => {},
    });
    const saved = await owner.request('GET', '/v1/space/location');
    expect(saved.data).toMatchObject({ location: { cloudflareAccountId: accountId, ...location } });
  });

  it('conserva el espacio si no se pudo borrar el secreto y registra el fallo del alta', async () => {
    const accountId = 'a'.repeat(32);
    const owner = space.device('uid-owner');
    const base = { identity: { accountId: owner.uid, email: 'organiza@example.com' }, spaceKey: OWNER_KEY, name: 'Equipo', accountId,
      proofKeys: owner.proofKeys, client: owner.client, directory: owner.directory, retryDelays: [] };
    const first = provisioned(accountId);
    await completeSpaceProvisioning({ ...base, ...first, deleteSetupSecret: async () => { throw new Error('sin conexión'); } });
    expect(owner.service.list(owner.uid)).toHaveLength(1);
    expect(first.status()).toBe('setup_cleanup_pending');

    const intruder = space.device('uid-intruder');
    const second = provisioned(accountId);
    await expect(completeSpaceProvisioning({ ...base, ...second, identity: { accountId: intruder.uid, email: 'x@example.com' },
      proofKeys: intruder.proofKeys, client: intruder.client, directory: intruder.directory, deleteSetupSecret: async () => {} }))
      .rejects.toThrow('no se pudo registrar el espacio');
    expect(second.status()).toBe('bootstrap_failed');
    expect(intruder.service.list(intruder.uid)).toEqual([]);
  });

  it('se une con el enlace, guarda el espacio en este equipo y lo recupera', async () => {
    const owner = await space.owner();
    const guest = space.device('uid-guest');
    const { token } = await space.invite(owner, 'a@example.com');
    const link = space.invitationLink(token);

    const joined = await guest.service.join(guest.uid, { invitationLink: link, displayName: 'Persona', key: GUEST_KEY });
    expect(joined).toMatchObject({ ok: true, email: 'a@example.com', space: { name: 'Equipo', role: 'member' } });
    expect(guest.service.list(guest.uid)).toHaveLength(1);
    expect(guest.service.list('uid-otra-persona')).toEqual([]);

    guest.service.forget(guest.uid, joined.space.key);
    expect(guest.service.list(guest.uid)).toEqual([]);
    expect((await guest.service.join(guest.uid, { invitationLink: link, key: GUEST_KEY })).ok).toBe(true);
    expect(guest.service.list(guest.uid)).toHaveLength(1);
  });

  it('limita las operaciones y los destinos disponibles', async () => {
    const owner = space.device('uid-owner');
    await space.bootstrap(owner);
    const reference = owner.directory.save(owner.uid, { workerUrl: ORIGIN, name: 'Equipo', role: 'owner' });
    expect(Object.keys(SPACE_OPERATIONS)).not.toContain('create-approval');
    await expect(owner.service.run(owner.uid, reference.key, 'bootstrap', {})).rejects.toThrow('Operación no disponible.');
    await expect(owner.service.run(owner.uid, reference.key, 'constructor', {})).rejects.toThrow('Operación no disponible.');
    await expect(owner.service.run(owner.uid, 'b'.repeat(64), 'get-space', {})).rejects.toThrow('ya no está en este equipo');
    await expect(owner.service.run(owner.uid, reference.key, 'remove-member', { memberId: '../audit' })).rejects.toThrow('Solicitud inválida.');
    expect(() => owner.service.forget(owner.uid, reference.key)).toThrow('eres propietario');
  });

  it('administra integrantes con las operaciones permitidas', async () => {
    const owner = space.device('uid-owner');
    await space.bootstrap(owner);
    const { key } = owner.directory.save(owner.uid, { workerUrl: ORIGIN, name: 'Equipo', role: 'owner' });
    const run = (operation: string, params?: object) => owner.service.run(owner.uid, key, operation, params);

    const invitation = (await run('create-invitation', { email: 'a@example.com' })).data;
    expect((await run('list-invitations')).data.invitations).toHaveLength(1);
    const guest = space.device('uid-guest');
    const joined = await guest.service.join(guest.uid, { invitationLink: space.invitationLink(invitation.token), key: GUEST_KEY });
    const memberId = (await run('list-members')).data.members.find((item: any) => item.role === 'member').id;
    expect((await run('set-publish', { memberId, canPublish: true })).data.canPublish).toBe(true);
    expect((await guest.service.run(guest.uid, joined.space.key, 'get-space')).data.member.canPublish).toBe(true);
    const unused = (await run('create-invitation', { email: 'b@example.com' })).data;
    expect((await run('revoke-invitation', { invitationId: unused.id })).status).toBe(204);
    expect((await run('remove-device', { deviceId: guest.id })).status).toBe(204);
    expect((await run('remove-member', { memberId })).status).toBe(204);

    // Al confirmarse la revocación, el espacio desaparece del equipo retirado.
    expect(await guest.service.run(guest.uid, joined.space.key, 'get-space')).toMatchObject({ error: 'access_revoked' });
    expect(guest.service.list(guest.uid)).toEqual([]);
  });

  it('sale del espacio y puede volver con otra invitación', async () => {
    const owner = await space.owner();
    const guest = space.device('uid-guest');
    const first = await space.invite(owner, 'a@example.com');
    const joined = await guest.service.join(guest.uid, { invitationLink: space.invitationLink(first.token), key: GUEST_KEY });
    expect(await guest.service.leave(guest.uid, joined.space.key)).toEqual({ ok: true, workerUrl: ORIGIN });
    expect(guest.service.list(guest.uid)).toEqual([]);
    expect((await owner.request('GET', '/v1/members')).data.members).toHaveLength(1);

    expect((await guest.service.join(guest.uid, { invitationLink: space.invitationLink(first.token), key: GUEST_KEY })).ok).toBe(false);
    const second = await space.invite(owner, 'a@example.com');
    expect((await guest.service.join(guest.uid, { invitationLink: space.invitationLink(second.token), key: GUEST_KEY })).ok).toBe(true);
  });

  it('con un enlace sin correo y otra cuenta, el espacio rechaza sin gastar la invitación', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    const other = space.device('uid-otra');
    expect(await other.service.join(other.uid, { invitationLink: space.invitationLink(token), key: GUEST_KEY, email: 'otra@example.com' }))
      .toEqual({ ok: false, error: 'email_mismatch' });
    const guest = space.device('uid-guest');
    expect((await guest.service.join(guest.uid, { invitationLink: space.invitationLink(token), key: GUEST_KEY, email: 'a@example.com' })).ok)
      .toBe(true);
  });

  it('inicia sesión con la clave de la cuenta en un equipo nuevo', async () => {
    const owner = await space.owner();
    const laptop = space.device('uid-owner-laptop');
    const wrong = await laptop.service.login(laptop.uid, { workerUrl: ORIGIN, email: 'organiza@example.com', key: keyFor('otra') });
    expect(wrong).toMatchObject({ ok: false, error: 'invalid_credentials' });
    const signedIn = await laptop.service.login(laptop.uid, { workerUrl: ORIGIN, email: 'organiza@example.com', key: OWNER_KEY });
    expect(signedIn).toMatchObject({ ok: true, space: { name: 'Equipo', role: 'owner' }, member: { email: 'organiza@example.com' } });
    expect(laptop.service.list(laptop.uid)).toHaveLength(1);

    // Cerrar sesión retira solo este dispositivo.
    const deviceId = laptop.proofKeys.deviceId(laptop.uid, ORIGIN);
    await laptop.service.removeThisDevice(laptop.uid, ORIGIN);
    expect(laptop.proofKeys.deviceId(laptop.uid, ORIGIN)).toBeNull();
    const devices = space.database.rows('SELECT id, revoked_at AS revokedAt FROM devices') as Array<{ id: string; revokedAt: number | null }>;
    expect(devices.find((item) => item.id === deviceId)?.revokedAt).not.toBeNull();
    expect((await owner.request('GET', '/v1/space')).ok).toBe(true);
  });

  it('el dueño genera el enlace para restablecer y la persona elige otra contraseña', async () => {
    const owner = await space.owner();
    const { key } = owner.directory.save(owner.uid, { workerUrl: ORIGIN, name: 'Equipo', role: 'owner' });
    const guest = await space.member(owner, 'a@example.com');

    const created = await owner.service.run(owner.uid, key, 'create-password-reset', { memberId: guest.memberId });
    expect(created).toMatchObject({ ok: true, data: { link: expect.stringMatching(/^gtm-tracking-agent:\/\/reset\?/) } });
    const link = parseResetLink(created.data.link);
    expect(link).toMatchObject({ workerUrl: ORIGIN, email: 'a@example.com' });

    const phone = space.device('uid-a-nuevo-equipo');
    const newKey = keyFor('a@example.com:nueva');
    // Un enlace con el correo alterado no se gasta.
    expect(await phone.service.resetPassword(phone.uid, { workerUrl: link.workerUrl, token: link.token, key: newKey, email: 'b@example.com' }))
      .toMatchObject({ ok: false, error: 'email_mismatch' });
    const reset = await phone.service.resetPassword(phone.uid, { workerUrl: link.workerUrl, token: link.token, key: newKey, email: link.email });
    expect(reset).toMatchObject({ ok: true, member: { email: 'a@example.com' }, space: { role: 'member' } });
    // Los demás dispositivos de la persona quedan fuera y la clave anterior ya no sirve.
    expect((await guest.request('GET', '/v1/space')).error).toBe('access_revoked');
    expect(await space.login(space.device('uid-x'), 'a@example.com', guest.key)).toMatchObject({ error: 'invalid_credentials' });
    expect((await space.login(space.device('uid-y'), 'a@example.com', newKey)).ok).toBe(true);
    const other = space.device('uid-z');
    expect(await other.service.resetPassword(other.uid, { workerUrl: link.workerUrl, token: link.token, key: keyFor('otra') }))
      .toMatchObject({ ok: false, error: 'reset_link_expired_or_used' });
  });

  it.each([
    `gtm-tracking-agent://invite?space=https%3A%2F%2Fexample.com&token=${'a'.repeat(64)}`,
    `gtm-tracking-agent://invite?space=https%3A%2F%2Fgtm-agent.team.workers.dev&token=${'a'.repeat(64)}&token=${'b'.repeat(64)}`,
    `gtm-tracking-agent://invite?space=https%3A%2F%2Fgtm-agent.team.workers.dev%2Fadmin&token=${'a'.repeat(64)}`,
    `https://invite?space=https%3A%2F%2Fgtm-agent.team.workers.dev&token=${'a'.repeat(64)}`,
    'gtm-tracking-agent://invite?space=https%3A%2F%2Fgtm-agent.team.workers.dev&token=short',
  ])('rechaza enlaces no válidos sin enviar nada', async (link) => {
    const guest = space.device('uid-guest');
    await expect(guest.service.join(guest.uid, { invitationLink: link, key: GUEST_KEY })).rejects.toThrow('El enlace de invitación no es válido.');
    expect(space.sent).toHaveLength(0);
  });
});
