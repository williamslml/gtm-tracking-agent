import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, keyFor, type TestSpace } from './testing/space.js';

const VERSION = { containerId: 'accounts/1/containers/2', versionId: '24', fingerprint: '1700000000000' };

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

describe('invitaciones', () => {
  it('toma el correo de la invitación y se usa una sola vez', async () => {
    const owner = await space.owner();
    const invitation = await space.invite(owner, 'Persona@Example.com ');
    const guest = space.device('uid-guest');
    // Otro correo no la gasta ni crea credencial: la clave se derivó con un correo que no es el invitado.
    expect(await guest.request('POST', '/v1/invitations/accept', {
      token: invitation.token, email: 'otra@example.com', key: keyFor('otra@example.com'),
    })).toMatchObject({ status: 409, error: 'email_mismatch' });
    expect(space.database.rows('SELECT * FROM member_credentials')).toHaveLength(1);
    const joined = await guest.request('POST', '/v1/invitations/accept', {
      token: invitation.token, email: 'PERSONA@example.com', key: keyFor('persona@example.com'),
    });
    expect(joined.status).toBe(201);
    expect(joined.data.member).toMatchObject({ email: 'persona@example.com', role: 'member', canPublish: false });

    expect(await space.accept(space.device('uid-second'), invitation.token))
      .toMatchObject({ status: 410, error: 'invitation_expired_or_used' });
    expect(space.database.rows('SELECT * FROM devices')).toHaveLength(2);
  });

  it('permite reintentar solo al equipo que la usó', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    const guest = space.device('uid-guest');
    const first = await space.accept(guest, token);
    const retry = await space.accept(guest, token);
    expect(retry.status).toBe(200);
    expect(retry.data.member.id).toBe(first.data.member.id);

    await owner.request('DELETE', `/v1/members/${first.data.member.id}`);
    expect(await space.accept(guest, token)).toMatchObject({ status: 410 });
  });

  it('solo un equipo gana cuando dos aceptan a la vez', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    const results = await Promise.all([
      space.accept(space.device('uid-one'), token),
      space.accept(space.device('uid-two'), token),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 410]);
    expect(space.database.rows('SELECT * FROM devices')).toHaveLength(2);
  });

  it('rechaza invitaciones revocadas, vencidas, reemplazadas o inventadas', async () => {
    const owner = await space.owner();
    const revoked = await space.invite(owner, 'a@example.com');
    expect((await owner.request('DELETE', `/v1/invitations/${revoked.id}`)).status).toBe(204);
    expect((await space.accept(space.device('u1'), revoked.token)).status).toBe(410);

    const expired = await space.invite(owner, 'b@example.com');
    space.database.exec('UPDATE invitations SET expires_at = 1 WHERE id = ?', expired.id);
    expect((await space.accept(space.device('u2'), expired.token)).status).toBe(410);

    const replaced = await space.invite(owner, 'c@example.com');
    await space.invite(owner, 'c@example.com');
    expect((await space.accept(space.device('u3'), replaced.token)).status).toBe(410);
    expect((await owner.request('GET', '/v1/invitations')).data.invitations).toHaveLength(1);

    expect((await space.accept(space.device('u4'), 'f'.repeat(64))).status).toBe(410);
    expect((await space.accept(space.device('u5'), 'short')).status).toBe(400);
  });

  it('guarda el hash y no el token', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    expect(JSON.stringify(space.database.rows('SELECT * FROM invitations'))).not.toContain(token);
  });

  it('no consume la invitación si el equipo ya pertenece al espacio', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    expect(await space.accept(owner, token)).toMatchObject({ status: 409, error: 'device_already_registered' });
    expect((await space.accept(space.device('u1'), token)).status).toBe(201);
  });

  it('invitar de nuevo a quien ya es integrante conserva sus permisos, cierra sus otros equipos y le deja un aviso', async () => {
    const owner = await space.owner();
    const first = await space.member(owner, 'a@example.com');
    await owner.request('PUT', `/v1/members/${first.memberId}/publish`, { canPublish: true });
    const approval = await first.request('POST', '/v1/approvals', VERSION);
    expect(approval.status).toBe(201);
    const reset = await owner.request('POST', `/v1/members/${first.memberId}/password-reset`);
    const invitation = await space.invite(owner, 'a@example.com');
    expect(invitation.existingMember).toBe(true);
    const laptop = space.device('uid-laptop');
    const second = await space.accept(laptop, invitation.token, keyFor('nueva'));
    expect(second.data.member).toMatchObject({ id: first.memberId, canPublish: true });
    // Quien usó la invitación ve el aviso marcado como propio.
    expect(second.data.notices).toEqual([expect.objectContaining({
      kind: 'reinvited', thisDevice: true, by: { email: 'organiza@example.com', displayName: 'Organizadora' },
    })]);
    expect(await first.request('GET', '/v1/space')).toMatchObject({ status: 403, error: 'access_revoked' });
    expect((await laptop.request('GET', '/v1/space')).status).toBe(200);
    expect(space.database.rows('SELECT revoked_at FROM approvals WHERE id = ?', approval.data.id)).toEqual([{ revoked_at: expect.any(Number) }]);
    // El enlace para restablecer que estaba pendiente ya no sirve.
    expect(await space.device('uid-x').request('POST', '/v1/auth/reset', { token: reset.data.token, key: keyFor('otra') }))
      .toMatchObject({ status: 410 });
    // En otro equipo, con la contraseña nueva, la persona ve cuándo y quién la cambió.
    const phone = await space.login(space.device('uid-phone'), 'a@example.com', keyFor('nueva'));
    expect(phone.data.notices).toEqual([{
      id: expect.any(String), kind: 'reinvited', createdAt: expect.any(Number),
      by: { email: 'organiza@example.com', displayName: 'Organizadora' }, thisDevice: false,
    }]);
  });

  it('una invitación para un correo nuevo no deja avisos', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    expect((await space.login(space.device('uid-x'), 'a@example.com', guest.key)).data.notices).toEqual([]);
  });

  it('suma un equipo a quien organiza sin crear otra persona organizadora', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'organiza@example.com');
    const laptop = space.device('uid-owner');
    expect((await space.accept(laptop, token)).data.member).toMatchObject({ id: owner.memberId, role: 'owner' });
    expect(space.database.rows('SELECT * FROM members')).toHaveLength(1);
  });
});

describe('permisos entre integrantes', () => {
  it('reserva la administración a quien organiza', async () => {
    const owner = await space.owner();
    const one = await space.member(owner, 'a@example.com');
    const two = await space.member(owner, 'b@example.com');
    const pending = await space.invite(owner, 'c@example.com');
    const forbidden = [
      one.request('POST', '/v1/invitations', { email: 'x@example.com' }),
      one.request('GET', '/v1/invitations'),
      one.request('DELETE', `/v1/invitations/${pending.id}`),
      one.request('DELETE', `/v1/members/${two.memberId}`),
      one.request('DELETE', `/v1/members/${owner.memberId}`),
      one.request('PUT', `/v1/members/${one.memberId}/publish`, { canPublish: true }),
      one.request('GET', '/v1/audit'),
    ];
    for (const result of await Promise.all(forbidden)) expect(result).toMatchObject({ status: 403, error: 'owner_required' });
    expect(await one.request('DELETE', `/v1/devices/${two.id}`)).toMatchObject({ status: 404, error: 'device_not_found' });
    expect((await two.request('GET', '/v1/space')).data.member.canPublish).toBe(false);
  });

  it('muestra los equipos ajenos solo a quien organiza', async () => {
    const owner = await space.owner();
    const one = await space.member(owner, 'a@example.com');
    const seenByMember = (await one.request('GET', '/v1/members')).data.members;
    expect(seenByMember.find((item: any) => item.id === owner.memberId).devices).toEqual([]);
    expect(seenByMember.find((item: any) => item.id === one.memberId).devices).toMatchObject([{ id: one.id, current: true }]);
    const seenByOwner = (await owner.request('GET', '/v1/members')).data.members;
    expect(seenByOwner.find((item: any) => item.id === one.memberId).devices).toMatchObject([{ id: one.id, current: false }]);
  });

  it('protege a la persona organizadora', async () => {
    const owner = await space.owner();
    expect(await owner.request('DELETE', `/v1/members/${owner.memberId}`))
      .toMatchObject({ status: 409, error: 'owner_cannot_leave_space' });
    expect(await owner.request('PUT', `/v1/members/${owner.memberId}/publish`, { canPublish: false }))
      .toMatchObject({ status: 409, error: 'owner_always_publishes' });
  });
});

describe('revocación', () => {
  it('corta el acceso de inmediato y anula sus enlaces pendientes', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const pending = await space.invite(owner, 'a@example.com');
    expect((await owner.request('DELETE', `/v1/members/${guest.memberId}`)).status).toBe(204);

    for (const [method, path] of [['GET', '/v1/space'], ['GET', '/v1/members'], ['GET', '/v1/sync/catalog']] as const) {
      expect(await guest.request(method, path)).toMatchObject({ status: 403, error: 'access_revoked' });
    }
    expect((await space.accept(guest, pending.token)).status).toBe(410);
    expect((await owner.request('GET', '/v1/members')).data.members).toHaveLength(1);
  });

  it('permite volver con una invitación nueva, sin capacidad de publicar ni equipos antiguos', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: true });
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    const { token } = await space.invite(owner, 'a@example.com');
    const laptop = space.device('uid-laptop');
    expect((await space.accept(laptop, token)).data.member).toMatchObject({ id: guest.memberId, canPublish: false });
    expect((await guest.request('GET', '/v1/space')).status).toBe(403);
  });

  it('permite que un integrante salga', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    expect((await guest.request('DELETE', `/v1/members/${guest.memberId}`)).status).toBe(204);
    expect((await guest.request('GET', '/v1/space')).status).toBe(403);
  });

  it('retira un solo equipo sin retirar a la persona', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const laptop = space.device('uid-laptop');
    expect((await space.login(laptop, 'a@example.com', guest.key)).status).toBe(201);
    expect((await laptop.request('DELETE', `/v1/devices/${guest.id}`)).status).toBe(204);
    expect(await guest.request('GET', '/v1/space')).toMatchObject({ error: 'access_revoked' });
    expect((await laptop.request('GET', '/v1/space')).status).toBe(200);
  });

  it('registra las acciones en la auditoría', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    const actions = (await owner.request('GET', '/v1/audit')).data.events.map((event: any) => event.action);
    expect(actions).toEqual(expect.arrayContaining(['space.created', 'invitation.created', 'device.registered', 'member.revoked']));
  });
});
