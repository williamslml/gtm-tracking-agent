import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestSpace, ORIGIN, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => { vi.useRealTimers(); space.close(); });

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

describe('alta del espacio', () => {
  it('registra a quien organiza una sola vez', async () => {
    const owner = space.device('uid-owner');
    const created = await space.bootstrap(owner);
    expect(created.status).toBe(201);
    expect(created.data.member).toMatchObject({ role: 'owner', canPublish: true, email: 'organiza@example.com' });

    const intruder = space.device('uid-intruder');
    expect(await space.bootstrap(intruder)).toMatchObject({ status: 409, error: 'space_already_initialized' });
    expect((await owner.request('GET', '/v1/space')).data).toMatchObject({ name: 'Equipo', member: { role: 'owner' } });
  });

  it('devuelve la misma respuesta si el mismo equipo reintenta', async () => {
    const owner = space.device('uid-owner');
    const first = await space.bootstrap(owner);
    const retry = await space.bootstrap(owner);
    expect(retry.status).toBe(200);
    expect(retry.data.member.id).toBe(first.data.member.id);
    expect(space.database.rows('SELECT * FROM members')).toHaveLength(1);
  });

  it('rechaza el alta sin el secreto de configuración', async () => {
    const owner = space.device('uid-owner');
    expect(await space.bootstrap(owner, { setupSecret: 'X'.repeat(43) })).toMatchObject({ status: 403, error: 'setup_not_authorized' });
    space.env.SETUP_SECRET = undefined;
    expect((await space.bootstrap(owner, { setupSecret: '' })).status).toBe(403);
    expect(space.database.rows('SELECT * FROM space')).toHaveLength(0);
  });
});

describe('prueba de posesión', () => {
  it('rechaza solicitudes sin firma o con un token de portador', async () => {
    await space.owner();
    const plain = await space.send(new Request(`${ORIGIN}/v1/space`));
    expect(plain.status).toBe(401);
    const bearer = await space.send(new Request(`${ORIGIN}/v1/space`, { headers: { Authorization: 'Bearer token-ajeno' } }));
    expect(bearer.status).toBe(401);
  });

  it('rechaza la repetición de una solicitud ya usada', async () => {
    const owner = await space.owner();
    expect((await owner.request('POST', '/v1/invitations', { email: 'a@example.com' })).status).toBe(201);
    const captured = space.sent.at(-1)!;
    const replay = await space.send(captured.clone());
    expect(replay.status).toBe(401);
    expect(await errorOf(replay)).toBe('replayed_request');
    expect(space.database.rows('SELECT * FROM invitations')).toHaveLength(1);
  });

  it('rechaza la repetición del alta', async () => {
    await space.owner();
    const replay = await space.send(space.sent.at(-1)!.clone());
    expect(replay.status).toBe(401);
    expect(await errorOf(replay)).toBe('replayed_request');
  });

  it('liga la firma al método, la dirección y el cuerpo', async () => {
    const owner = await space.owner();
    const body = Buffer.from(JSON.stringify({ email: 'a@example.com' }));
    const proof = owner.proofKeys.createRequestProof(owner.uid, ORIGIN, `${ORIGIN}/v1/invitations`, 'POST', body);
    const attempt = (method: string, path: string, content?: string) => space.send(new Request(`${ORIGIN}${path}`, {
      method, headers: { 'X-GTM-Agent-Proof': proof }, body: content,
    }));
    expect((await attempt('POST', '/v1/invitations', '{"email":"otro@example.com"}')).status).toBe(401);
    expect((await attempt('POST', '/v1/invitations?x=1', body.toString())).status).toBe(401);
    expect((await attempt('POST', '/v1/approvals', body.toString())).status).toBe(401);
    expect((await attempt('PUT', '/v1/invitations', body.toString())).status).toBe(401);
    expect((await attempt('POST', '/v1/invitations', body.toString())).status).toBe(201);
  });

  it('no acepta una firma hecha para otro espacio', async () => {
    const owner = await space.owner();
    const otherOrigin = 'https://gtm-agent-other.team.workers.dev';
    owner.proofKeys.ensureKey(owner.uid, otherOrigin);
    const proof = owner.proofKeys.createRequestProof(owner.uid, otherOrigin, `${otherOrigin}/v1/space`, 'GET', Buffer.alloc(0));
    expect((await space.send(new Request(`${ORIGIN}/v1/space`, { headers: { 'X-GTM-Agent-Proof': proof } }))).status).toBe(401);
  });

  it('rechaza equipos no registrados', async () => {
    await space.owner();
    expect(await space.device('uid-stranger').request('GET', '/v1/space')).toMatchObject({ status: 401, error: 'unauthorized' });
  });

  it('rechaza pruebas vencidas y explica el reloj desajustado', async () => {
    const owner = await space.owner();
    for (const offset of [-10 * 60_000, 10 * 60_000]) {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + offset });
      const proof = owner.proofKeys.createRequestProof(owner.uid, ORIGIN, `${ORIGIN}/v1/space`, 'GET', Buffer.alloc(0));
      vi.useRealTimers();
      const response = await space.send(new Request(`${ORIGIN}/v1/space`, { headers: { 'X-GTM-Agent-Proof': proof } }));
      expect(response.status).toBe(401);
      expect(await errorOf(response)).toBe('device_clock_invalid');
    }
  });

  it('limita el tamaño del cuerpo', async () => {
    await space.owner();
    const response = await space.send(new Request(`${ORIGIN}/v1/invitations`, { method: 'POST', body: 'x'.repeat(300 * 1024) }));
    expect(response.status).toBe(413);
  });

  it('no expone cabeceras CORS', async () => {
    const response = await space.send(new Request(`${ORIGIN}/health`));
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('exige la firma también en rutas que no existen', async () => {
    const owner = await space.owner();
    expect((await space.send(new Request(`${ORIGIN}/v1/no-existe`))).status).toBe(401);
    expect(await owner.request('GET', '/v1/no-existe')).toMatchObject({ status: 404, error: 'not_found' });
  });
});

describe('errores internos', () => {
  it('responden un código genérico sin detalles ni registros sensibles', async () => {
    const owner = await space.owner();
    const detail = 'D1_ERROR: tabla members con token secreto-interno';
    space.env.DB = {
      prepare: () => { throw new Error(detail); },
      batch: () => Promise.reject(new Error(detail)),
    } as unknown as D1Database;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const result = await owner.request('GET', '/v1/space');
      expect(result).toEqual({ ok: false, status: 500, error: 'internal_error' });
      const response = space.sent.at(-1) as Request;
      const raw = await (await space.send(response)).text();
      expect(raw).not.toContain('secreto-interno');
      expect(JSON.stringify(logged.mock.calls)).not.toContain('secreto-interno');
    } finally {
      logged.mockRestore();
    }
  });
});
