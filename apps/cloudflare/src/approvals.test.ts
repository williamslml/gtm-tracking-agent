import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

const VERSION = { containerId: 'accounts/1/containers/2', versionId: '24', fingerprint: '1700000000000' };

async function publisher() {
  const owner = await space.owner();
  const guest = await space.member(owner);
  await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: true });
  return { owner, guest };
}

const approve = (device: ReturnType<TestSpace['device']>) => device.request('POST', '/v1/approvals', VERSION);
const consume = (device: ReturnType<TestSpace['device']>, id: string, target = VERSION) =>
  device.request('POST', `/v1/approvals/${id}/consume`, target);

describe('aprobaciones de publicación', () => {
  it('solo las crea quien puede publicar', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    expect(await approve(guest)).toMatchObject({ status: 403, error: 'publish_not_allowed' });
    expect((await approve(owner)).status).toBe(201);
    await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: true });
    expect((await approve(guest)).status).toBe(201);
  });

  it('exige contenedor, versión y huella', async () => {
    const owner = await space.owner();
    for (const missing of ['containerId', 'versionId', 'fingerprint']) {
      expect((await owner.request('POST', '/v1/approvals', { ...VERSION, [missing]: '' })).status).toBe(400);
    }
  });

  it('se consume una sola vez', async () => {
    const { guest } = await publisher();
    const { id } = (await approve(guest)).data;
    expect((await consume(guest, id)).status).toBe(200);
    expect(await consume(guest, id)).toMatchObject({ status: 409, error: 'approval_already_used' });
  });

  it('no se puede consumir dos veces ni a la vez', async () => {
    const { guest } = await publisher();
    const { id } = (await approve(guest)).data;
    const results = await Promise.all([consume(guest, id), consume(guest, id)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(space.database.rows("SELECT * FROM audit_events WHERE action = 'approval.consumed'")).toHaveLength(1);
  });

  it('queda ligada al contenedor, la versión y la huella exactos', async () => {
    const { guest } = await publisher();
    const { id } = (await approve(guest)).data;
    for (const change of [{ containerId: 'accounts/1/containers/3' }, { versionId: '25' }, { fingerprint: '1' }]) {
      expect(await consume(guest, id, { ...VERSION, ...change })).toMatchObject({ status: 409, error: 'approval_mismatch' });
    }
    expect((await consume(guest, id)).status).toBe(200);
  });

  it('vence', async () => {
    const { guest } = await publisher();
    const { id, expiresAt } = (await approve(guest)).data;
    expect(expiresAt - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
    space.database.exec('UPDATE approvals SET expires_at = 1 WHERE id = ?', id);
    expect(await consume(guest, id)).toMatchObject({ status: 410, error: 'approval_expired' });
  });

  it('no sirve a otra persona ni a otro equipo', async () => {
    const { owner, guest } = await publisher();
    const { id } = (await approve(guest)).data;
    expect(await consume(owner, id)).toMatchObject({ status: 404, error: 'approval_not_found' });
    const laptop = space.device('uid-laptop');
    expect((await space.login(laptop, 'integrante@example.com', guest.key)).status).toBe(201);
    expect(await consume(owner, id)).toMatchObject({ status: 404 });
    expect(await consume(laptop, id)).toMatchObject({ status: 404 });
    expect((await consume(guest, id)).status).toBe(200);
  });

  it('se anula al quitar la capacidad, aunque se vuelva a conceder', async () => {
    const { owner, guest } = await publisher();
    const { id } = (await approve(guest)).data;
    await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: false });
    await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: true });
    expect(await consume(guest, id)).toMatchObject({ status: 409, error: 'approval_revoked' });
  });

  it('no se puede usar después de retirar a la persona', async () => {
    const { owner, guest } = await publisher();
    const { id } = (await approve(guest)).data;
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect(await consume(guest, id)).toMatchObject({ status: 403, error: 'access_revoked' });
    expect(space.database.rows('SELECT consumed_at FROM approvals')).toEqual([{ consumed_at: null }]);
  });

  it('se anula al quitar el equipo que la creó, sin afectar a los otros equipos', async () => {
    const { guest } = await publisher();
    const laptop = space.device('uid-laptop');
    expect((await space.login(laptop, 'integrante@example.com', guest.key)).status).toBe(201);
    const fromGuest = (await approve(guest)).data.id;
    const fromLaptop = (await approve(laptop)).data.id;
    expect((await guest.request('DELETE', `/v1/devices/${laptop.id}`)).status).toBe(204);
    expect(space.database.rows('SELECT id FROM approvals WHERE revoked_at IS NOT NULL')).toEqual([{ id: fromLaptop }]);
    expect(await consume(laptop, fromLaptop)).toMatchObject({ status: 403, error: 'access_revoked' });
    expect((await consume(guest, fromGuest)).status).toBe(200);
  });

  it('rechaza una aprobación inexistente', async () => {
    const owner = await space.owner();
    expect(await consume(owner, crypto.randomUUID())).toMatchObject({ status: 404 });
  });
});
