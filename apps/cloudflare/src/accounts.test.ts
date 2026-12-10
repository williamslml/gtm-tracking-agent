import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, keyFor, ORIGIN, OWNER_KEY, type TestSpace } from './testing/space.js';
import { createRequire } from 'node:module';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- módulo CommonJS sin tipos.
const { createSpaceClient }: any = createRequire(import.meta.url)('../../desktop/src/space-client.cjs');

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

const OWNER_EMAIL = 'organiza@example.com';
const IP_A = '203.0.113.7';
const IP_B = '192.0.2.44';

type Device = ReturnType<TestSpace['device']>;

/** Inicio de sesión firmado como si llegara desde `ip`. */
function send(device: Device, email: string, key: string, ip: string) {
  const body = Buffer.from(JSON.stringify({ email, key }));
  const proof = device.proofKeys.createRequestProof(device.uid, ORIGIN, `${ORIGIN}/v1/auth/login`, 'POST', body);
  return space.send(new Request(`${ORIGIN}/v1/auth/login`, {
    method: 'POST', headers: { 'X-GTM-Agent-Proof': proof, 'cf-connecting-ip': ip, 'content-type': 'application/json' }, body,
  }));
}

async function loginFrom(device: Device, email: string, key: string, ip: string) {
  const response = await send(device, email, key, ip);
  const data = await response.json() as Record<string, unknown>;
  return { status: response.status, error: data.error as string | undefined, data };
}

describe('credenciales en el alta', () => {
  it('el alta del espacio exige la clave y guarda solo su verificador', async () => {
    const owner = space.device('uid-owner');
    expect(await space.bootstrap(owner, { key: undefined })).toMatchObject({ status: 400, error: 'invalid_key' });
    expect(await space.bootstrap(owner, { key: 'corta' })).toMatchObject({ status: 400, error: 'invalid_key' });
    expect((await space.bootstrap(owner)).status).toBe(201);
    const stored = space.database.rows<{ verifier: string }>('SELECT verifier FROM member_credentials');
    expect(stored).toHaveLength(1);
    expect(stored[0]!.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(space.database.rows('SELECT * FROM member_credentials'))).not.toContain(OWNER_KEY);
  });

  it('sin el secreto de credenciales las rutas de cuentas no funcionan', async () => {
    space.env.PASSWORD_PEPPER = undefined;
    const owner = space.device('uid-owner');
    expect(await space.bootstrap(owner)).toMatchObject({ status: 503, error: 'auth_not_configured' });
    expect(await space.login(space.device('uid-x'), OWNER_EMAIL, OWNER_KEY))
      .toMatchObject({ status: 503, error: 'auth_not_configured' });
  });

  it('aceptar una invitación exige la clave y crea la credencial', async () => {
    const owner = await space.owner();
    const { token } = await space.invite(owner, 'a@example.com');
    const guest = space.device('uid-guest');
    expect(await guest.request('POST', '/v1/invitations/accept', { token })).toMatchObject({ status: 400, error: 'invalid_key' });
    expect((await space.accept(guest, token, keyFor('a@example.com'))).status).toBe(201);
    expect((await space.login(space.device('uid-laptop'), 'a@example.com', keyFor('a@example.com'))).status).toBe(201);
  });

  it('una invitación nueva reemplaza la credencial de quien ya es integrante', async () => {
    const owner = await space.owner();
    const first = await space.member(owner, 'a@example.com');
    const { token } = await space.invite(owner, 'a@example.com');
    expect((await space.accept(space.device('uid-laptop'), token, keyFor('nueva'))).status).toBe(201);
    expect(await space.login(space.device('uid-x'), 'a@example.com', first.key)).toMatchObject({ status: 401 });
    expect((await space.login(space.device('uid-y'), 'a@example.com', keyFor('nueva'))).status).toBe(201);
  });
});

describe('inicio de sesión', () => {
  it('registra el dispositivo que firma y responde como el alta', async () => {
    const owner = await space.owner();
    const laptop = space.device('uid-laptop');
    expect(await laptop.request('GET', '/v1/space')).toMatchObject({ status: 401 });
    const signedIn = await space.login(laptop, ' Organiza@Example.com ', OWNER_KEY);
    expect(signedIn.status).toBe(201);
    expect(signedIn.data).toMatchObject({
      spaceName: 'Equipo', deviceId: laptop.id, member: { id: owner.memberId, email: OWNER_EMAIL, role: 'owner', canPublish: true },
    });
    expect((await laptop.request('GET', '/v1/space')).status).toBe(200);
    const actions = (await owner.request('GET', '/v1/audit')).data.events.map((event: any) => event.action);
    expect(actions).toContain('device.signed_in');
  });

  it('responde igual con una clave incorrecta que con un correo desconocido', async () => {
    const owner = await space.owner();
    await space.member(owner, 'a@example.com');
    const wrongKey = await space.login(space.device('uid-1'), 'a@example.com', keyFor('otra'));
    const unknown = await space.login(space.device('uid-2'), 'nadie@example.com', keyFor('otra'));
    expect(wrongKey).toEqual({ ok: false, status: 401, error: 'invalid_credentials' });
    expect(unknown).toEqual(wrongKey);
    expect(space.database.rows('SELECT * FROM devices')).toHaveLength(2);
  });

  it('a una persona retirada solo le dice que ya no está si la clave es correcta', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect(await space.login(space.device('uid-x'), 'a@example.com', guest.key)).toMatchObject({ status: 403, error: 'access_revoked' });
    expect(await space.login(space.device('uid-y'), 'a@example.com', keyFor('otra'))).toMatchObject({ status: 401, error: 'invalid_credentials' });
    expect(space.database.rows('SELECT * FROM devices WHERE revoked_at IS NULL AND member_id = ?', guest.memberId)).toEqual([]);
  });

  it('bloquea el correo en esa IP desde el quinto fallo, con espera creciente, y el acierto reinicia los contadores', async () => {
    await space.owner();
    const laptop = space.device('uid-laptop');
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(await loginFrom(laptop, OWNER_EMAIL, keyFor(`mala-${attempt}`), IP_A)).toMatchObject({ status: 401, error: 'invalid_credentials' });
    }
    expect(await loginFrom(laptop, OWNER_EMAIL, OWNER_KEY, IP_A)).toMatchObject({ status: 429, error: 'try_later' });
    const pair = () => space.database.rows<{ failed: number; locked_until: number }>('SELECT failed, locked_until FROM login_ip_failures')[0]!;
    const now = Math.floor(Date.now() / 1000);
    expect(pair().locked_until - now).toBeGreaterThan(25);
    expect(pair().locked_until - now).toBeLessThanOrEqual(30);

    // Vencido el bloqueo, otro fallo duplica la espera.
    space.database.exec('UPDATE login_ip_failures SET locked_until = 0');
    expect((await loginFrom(laptop, OWNER_EMAIL, keyFor('mala-6'), IP_A)).status).toBe(401);
    expect(pair().locked_until - now).toBeGreaterThan(55);
    expect(pair().locked_until - now).toBeLessThanOrEqual(61);

    space.database.exec('UPDATE login_ip_failures SET locked_until = 0');
    expect((await loginFrom(laptop, OWNER_EMAIL, OWNER_KEY, IP_A)).status).toBe(201);
    expect(space.database.rows('SELECT * FROM login_ip_failures')).toEqual([]);
    expect(space.database.rows('SELECT * FROM login_failures')).toEqual([]);
  });

  it('quien prueba contraseñas desde otra red no deja fuera a la persona', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    for (let attempt = 1; attempt <= 8; attempt++) await loginFrom(space.device(`uid-atacante-${attempt}`), 'a@example.com', keyFor('mala'), IP_A);
    expect(await loginFrom(space.device('uid-atacante'), 'a@example.com', guest.key, IP_A)).toMatchObject({ status: 429 });
    // Desde su propia red entra sin esperar.
    expect((await loginFrom(space.device('uid-laptop'), 'a@example.com', guest.key, IP_B)).status).toBe(201);
    // El acierto solo limpia su IP: la otra sigue bloqueada.
    expect(await loginFrom(space.device('uid-atacante-9'), 'a@example.com', keyFor('mala'), IP_A)).toMatchObject({ status: 429 });
  });

  it('desde muchas IP, el tope del correo bloquea desde el fallo 20 y nunca más de 15 minutos', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    for (let attempt = 1; attempt <= 20; attempt++) {
      const result = await loginFrom(space.device(`uid-${attempt}`), 'a@example.com', keyFor('mala'), `198.51.100.${attempt}`);
      expect(result).toMatchObject({ status: 401, error: 'invalid_credentials' });
    }
    const limited = await loginFrom(space.device('uid-21'), 'a@example.com', guest.key, IP_B);
    expect(limited).toMatchObject({ status: 429, error: 'try_later' });
    const cap = () => space.database.rows<{ locked_until: number }>('SELECT locked_until FROM login_failures')[0]!.locked_until;
    const now = Math.floor(Date.now() / 1000);
    expect(cap() - now).toBeGreaterThan(55);
    expect(cap() - now).toBeLessThanOrEqual(60);
    // Cada fallo siguiente duplica la espera, sin pasar de 15 minutos.
    for (let attempt = 22; attempt <= 30; attempt++) {
      space.database.exec('UPDATE login_failures SET locked_until = 0');
      await loginFrom(space.device(`uid-${attempt}`), 'a@example.com', keyFor('mala'), `198.51.100.${attempt}`);
    }
    expect(cap() - now).toBeGreaterThan(890);
    expect(cap() - now).toBeLessThanOrEqual(901);
  });

  it('un correo desconocido se bloquea igual que uno conocido, sin guardar el correo ni la IP', async () => {
    await space.owner();
    const outcomes = async (email: string) => {
      const statuses: unknown[] = [];
      for (let attempt = 1; attempt <= 6; attempt++) {
        const result = await loginFrom(space.device(`uid-${email}-${attempt}`), email, keyFor(`mala-${attempt}`), IP_A);
        statuses.push({ status: result.status, error: result.error });
      }
      return statuses;
    };
    const known = await outcomes(OWNER_EMAIL);
    const unknown = await outcomes('nadie@example.com');
    expect(unknown).toEqual(known);
    expect(known.at(-1)).toEqual({ status: 429, error: 'try_later' });
    expect(known.slice(0, 5)).toEqual(Array(5).fill({ status: 401, error: 'invalid_credentials' }));
    const stored = JSON.stringify([
      space.database.rows('SELECT * FROM login_failures'),
      space.database.rows('SELECT * FROM login_ip_failures'),
      space.database.rows('SELECT * FROM login_attempts'),
    ]);
    for (const secret of ['nadie', 'organiza', IP_A, '203.0.113']) expect(stored).not.toContain(secret);
  });

  it('el restablecimiento por enlace quita el bloqueo en todas las IP', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    for (let attempt = 1; attempt <= 5; attempt++) await loginFrom(space.device(`u${attempt}`), 'a@example.com', keyFor('mala'), IP_A);
    expect((await loginFrom(space.device('u6'), 'a@example.com', guest.key, IP_A)).status).toBe(429);
    const { token } = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data;
    expect((await space.device('uid-phone').request('POST', '/v1/auth/reset', { token, key: keyFor('nueva') })).status).toBe(201);
    expect(space.database.rows('SELECT * FROM login_failures')).toEqual([]);
    expect(space.database.rows('SELECT * FROM login_ip_failures')).toEqual([]);
    expect((await loginFrom(space.device('u7'), 'a@example.com', keyFor('nueva'), IP_A)).status).toBe(201);
  });

  it('limita los intentos por dirección IP', async () => {
    await space.owner();
    const laptop = space.device('uid-laptop');
    let counter = 0;
    // Un correo distinto por intento, para medir solo el límite por IP y no el bloqueo por correo.
    const attempt = (ip: string) => send(laptop, `nadie${++counter}@example.com`, keyFor('x'), ip);
    for (let i = 0; i < 30; i++) expect((await attempt('203.0.113.7')).status).toBe(401);
    const limited = await attempt('203.0.113.7');
    expect(limited.status).toBe(429);
    const payload = await limited.json() as { error: string; retryAfterSeconds: number };
    expect(payload.error).toBe('try_later');
    expect(payload.retryAfterSeconds).toBeGreaterThan(0);
    expect(limited.headers.get('retry-after')).toBe(String(payload.retryAfterSeconds));
    expect((await attempt('198.51.100.1')).status).toBe(401);
  });

  it('rechaza repetir una solicitud de inicio de sesión', async () => {
    await space.owner();
    expect((await space.login(space.device('uid-laptop'), OWNER_EMAIL, OWNER_KEY)).status).toBe(201);
    const replay = await space.send(space.sent.at(-1)!.clone());
    expect(replay.status).toBe(401);
    expect(((await replay.json()) as { error: string }).error).toBe('replayed_request');
  });

  it('no toma un dispositivo activo de otra persona', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    expect(await space.login(guest, OWNER_EMAIL, OWNER_KEY)).toMatchObject({ status: 409, error: 'device_already_registered' });
  });
});

describe('cerrar sesión', () => {
  it('cada dispositivo puede quitarse a sí mismo y volver a entrar con su clave', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    expect((await guest.request('DELETE', `/v1/devices/${guest.id}`)).status).toBe(204);
    expect(await guest.request('GET', '/v1/space')).toMatchObject({ status: 403, error: 'access_revoked' });
    expect((await space.login(guest, 'a@example.com', guest.key)).status).toBe(201);
    expect((await guest.request('GET', '/v1/space')).status).toBe(200);

    expect((await owner.request('DELETE', `/v1/devices/${owner.id}`)).status).toBe(204);
    expect((await space.login(owner, OWNER_EMAIL, OWNER_KEY)).status).toBe(201);
  });
});

describe('restablecer la contraseña', () => {
  async function setup() {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const created = await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`);
    expect(created.status).toBe(201);
    return { owner, guest, token: created.data.token as string, expiresAt: created.data.expiresAt as number };
  }
  const reset = (from: ReturnType<TestSpace['device']>, token: string, key: string) =>
    from.request('POST', '/v1/auth/reset', { token, key });

  it('solo quien organiza genera el enlace, válido 24 horas y guardado como hash', async () => {
    const { owner, guest, token, expiresAt } = await setup();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(expiresAt - Math.floor(Date.now() / 1000)).toBeGreaterThan(24 * 3600 - 5);
    expect(JSON.stringify(space.database.rows('SELECT * FROM password_resets'))).not.toContain(token);
    expect(await guest.request('POST', `/v1/members/${owner.memberId}/password-reset`))
      .toMatchObject({ status: 403, error: 'owner_required' });
    expect(await owner.request('POST', '/v1/members/no-existe/password-reset')).toMatchObject({ status: 404, error: 'member_not_found' });
  });

  it('cambia la clave, cierra los dispositivos anteriores y registra el que firma', async () => {
    const { owner, guest, token } = await setup();
    const phone = space.device('uid-phone');
    const done = await reset(phone, token, keyFor('nueva'));
    expect(done.status).toBe(201);
    expect(done.data).toMatchObject({ deviceId: phone.id, member: { id: guest.memberId, email: 'a@example.com' } });
    expect(await guest.request('GET', '/v1/space')).toMatchObject({ status: 403, error: 'access_revoked' });
    expect((await phone.request('GET', '/v1/space')).status).toBe(200);
    expect(await space.login(space.device('uid-x'), 'a@example.com', guest.key)).toMatchObject({ status: 401, error: 'invalid_credentials' });
    expect((await space.login(space.device('uid-y'), 'a@example.com', keyFor('nueva'))).status).toBe(201);
    expect((await owner.request('GET', '/v1/space')).status).toBe(200);
    const actions = (await owner.request('GET', '/v1/audit')).data.events.map((event: any) => event.action);
    expect(actions).toEqual(expect.arrayContaining(['member.password_reset_link_created', 'member.password_reset']));
  });

  it('el enlace se usa una sola vez; solo el mismo dispositivo puede repetir la respuesta', async () => {
    const { token } = await setup();
    const phone = space.device('uid-phone');
    expect((await reset(phone, token, keyFor('nueva'))).status).toBe(201);
    expect((await reset(phone, token, keyFor('nueva'))).status).toBe(200);
    expect(await reset(space.device('uid-other'), token, keyFor('otra')))
      .toMatchObject({ status: 410, error: 'reset_link_expired_or_used' });
    expect(await space.login(space.device('uid-z'), 'a@example.com', keyFor('otra'))).toMatchObject({ status: 401 });
  });

  it('con otro correo no toca la credencial ni gasta el enlace', async () => {
    const { guest, token } = await setup();
    const phone = space.device('uid-phone');
    // Un enlace con el correo alterado haría derivar la clave con otro correo.
    expect(await phone.request('POST', '/v1/auth/reset', { token, key: keyFor('nueva'), email: 'otra@example.com' }))
      .toMatchObject({ status: 409, error: 'email_mismatch' });
    expect(await phone.request('POST', '/v1/auth/reset', { token, key: keyFor('nueva'), email: 'no es correo' }))
      .toMatchObject({ status: 400, error: 'invalid_email' });
    expect((await space.login(space.device('uid-x'), 'a@example.com', guest.key)).status).toBe(201);
    expect((await phone.request('POST', '/v1/auth/reset', { token, key: keyFor('nueva'), email: ' A@Example.com ' })).status).toBe(201);
  });

  it('una repetición simultánea de la misma solicitud responde replayed_request, no un error interno', async () => {
    const { token } = await setup();
    const phone = space.device('uid-phone');
    // Se arma la solicitud firmada sin enviarla y se envía dos veces a la vez.
    let captured: Request | null = null;
    const capture = createSpaceClient({ proofKeys: phone.proofKeys, fetchImpl: async (url: string, init: RequestInit) => {
      captured = new Request(url, init);
      return new Response(null, { status: 204 });
    } });
    await capture.request({ accountId: phone.uid, origin: ORIGIN, method: 'POST', path: '/v1/auth/reset', body: { token, key: keyFor('nueva') } });
    const request = captured as unknown as Request;
    const responses = await Promise.all([space.send(request.clone()), space.send(request.clone())]);
    const results = await Promise.all(responses.map(async (response) => ({ status: response.status, ...(await response.json() as object) })));
    expect(results.map((result) => result.status).sort()).toEqual([201, 401]);
    expect(results.find((result) => result.status === 401)).toMatchObject({ error: 'replayed_request' });
  });

  it('rechaza enlaces vencidos, reemplazados, inventados o de personas retiradas', async () => {
    const { owner, guest, token } = await setup();
    space.database.exec('UPDATE password_resets SET expires_at = 1');
    expect(await reset(space.device('u1'), token, keyFor('n'))).toMatchObject({ status: 410, error: 'reset_link_expired_or_used' });

    const first = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data.token;
    const second = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data.token;
    expect((await reset(space.device('u2'), first, keyFor('n'))).status).toBe(410);
    expect(await reset(space.device('u3'), 'f'.repeat(64), keyFor('n'))).toMatchObject({ status: 410 });
    expect(await reset(space.device('u4'), 'corto', keyFor('n'))).toMatchObject({ status: 400, error: 'invalid_reset_link' });
    expect(await reset(space.device('u5'), second, 'corta')).toMatchObject({ status: 400, error: 'invalid_key' });

    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect((await reset(space.device('u6'), second, keyFor('n'))).status).toBe(410);
    expect((await guest.request('GET', '/v1/space')).status).toBe(403);
  });
});

describe('regla de correo', () => {
  it('acepta Gmail y correos de empresa, y rechaza otros proveedores personales', async () => {
    expect(await space.bootstrap(space.device('uid-a'), { email: 'persona@hotmail.com' }))
      .toMatchObject({ status: 400, error: 'email_domain_not_allowed' });
    const owner = space.device('uid-b');
    expect((await space.bootstrap(owner, { email: 'persona@gmail.com' })).status).toBe(201);

    for (const email of ['otra@gmail.com', 'otra@googlemail.com', 'ana@empresa.com.pe']) {
      expect((await owner.request('POST', '/v1/invitations', { email })).status).toBe(201);
    }
    for (const email of ['x@hotmail.com', 'x@Outlook.com', 'x@yahoo.com', 'x@icloud.com', 'x@proton.me',
      'x@hotmail.es', 'x@yahoo.com.mx', 'x@outlook.es', 'x@mail.yahoo.com', 'x@live.co.uk', 'x@gmx.de']) {
      expect(await owner.request('POST', '/v1/invitations', { email })).toMatchObject({ status: 400, error: 'email_domain_not_allowed' });
    }
  });

  it('normaliza el correo igual que el escritorio: NFC, minúsculas y dominio en ASCII', async () => {
    const owner = await space.owner();
    const created = await owner.request('POST', '/v1/invitations', { email: ' Jose\u0301@Bücher.DE ' });
    expect(created).toMatchObject({ status: 201, data: { email: 'josé@xn--bcher-kva.de' } });
    expect(await owner.request('POST', '/v1/invitations', { email: 'x@empresa' })).toMatchObject({ status: 400, error: 'invalid_email' });
    // El mismo correo escrito de otra forma es la misma persona.
    const guest = space.device('uid-guest');
    expect((await space.accept(guest, created.data.token, keyFor('jose'))).status).toBe(201);
    expect((await space.login(space.device('uid-2'), 'JOSÉ@xn--bcher-kva.de', keyFor('jose'))).status).toBe(201);
  });
});

describe('cambiar la contraseña desde un dispositivo con sesión', () => {
  const change = (device: Device, key: string) => device.request('PUT', '/v1/me/credential', { key });

  it('cambia la clave, cierra los otros dispositivos y sus aprobaciones, y deja este', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    await owner.request('PUT', `/v1/members/${guest.memberId}/publish`, { canPublish: true });
    const laptop = space.device('uid-laptop');
    expect((await space.login(laptop, 'a@example.com', guest.key)).status).toBe(201);
    const approval = await laptop.request('POST', '/v1/approvals', { containerId: 'accounts/1/containers/2', versionId: '3', fingerprint: '1' });
    expect(approval.status).toBe(201);
    const reset = await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`);

    expect(await change(guest, keyFor('nueva'))).toMatchObject({ status: 200, data: { changed: true } });
    expect((await guest.request('GET', '/v1/space')).status).toBe(200);
    expect(await laptop.request('GET', '/v1/space')).toMatchObject({ status: 403, error: 'access_revoked' });
    expect(space.database.rows('SELECT revoked_at FROM approvals WHERE id = ?', approval.data.id)).toEqual([{ revoked_at: expect.any(Number) }]);
    expect(await space.device('uid-r').request('POST', '/v1/auth/reset', { token: reset.data.token, key: keyFor('x') }))
      .toMatchObject({ status: 410 });
    expect(await space.login(space.device('uid-x'), 'a@example.com', guest.key)).toMatchObject({ status: 401 });
    expect((await space.login(space.device('uid-y'), 'a@example.com', keyFor('nueva'))).status).toBe(201);
    const actions = (await owner.request('GET', '/v1/audit')).data.events.map((event: any) => event.action);
    expect(actions).toContain('member.password_changed');
  });

  it('si la clave ya era esa no cierra nada', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const laptop = space.device('uid-laptop');
    await space.login(laptop, 'a@example.com', guest.key);
    expect(await change(guest, guest.key)).toMatchObject({ status: 200, data: { changed: false } });
    expect((await laptop.request('GET', '/v1/space')).status).toBe(200);
  });

  it('un dispositivo que no entró hace poco no puede cambiarla solo con su firma', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    space.database.exec('UPDATE devices SET authenticated_at = authenticated_at - 601 WHERE id = ?', guest.id);
    expect(await change(guest, keyFor('nueva'))).toMatchObject({ status: 403, error: 'reauthentication_required' });
    // Tampoco sirve para saber si una clave es la actual.
    expect(await change(guest, guest.key)).toMatchObject({ status: 403, error: 'reauthentication_required' });
    expect(space.database.rows('SELECT * FROM devices WHERE revoked_at IS NOT NULL')).toEqual([]);
    expect((await space.login(space.device('uid-x'), 'a@example.com', guest.key)).status).toBe(201);
  });

  it('con la clave actual sí la cambia, aunque el dispositivo no haya entrado hace poco', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    space.database.exec('UPDATE devices SET authenticated_at = NULL WHERE id = ?', guest.id);
    expect(await guest.request('PUT', '/v1/me/credential', { key: keyFor('nueva'), currentKey: keyFor('otra') }))
      .toMatchObject({ status: 401, error: 'invalid_credentials' });
    expect(space.database.rows('SELECT * FROM login_failures')).toHaveLength(1);
    expect(await guest.request('PUT', '/v1/me/credential', { key: keyFor('nueva'), currentKey: guest.key }))
      .toMatchObject({ status: 200, data: { changed: true } });
    expect((await space.login(space.device('uid-y'), 'a@example.com', keyFor('nueva'))).status).toBe(201);
  });

  it('tras entrar con este dispositivo hace poco, la lleva sin la clave anterior (propagación)', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    space.database.exec('UPDATE devices SET authenticated_at = authenticated_at - 3600 WHERE id = ?', guest.id);
    const laptop = space.device('uid-laptop');
    expect((await space.login(laptop, 'a@example.com', guest.key)).status).toBe(201);
    expect(await change(laptop, keyFor('nueva'))).toMatchObject({ status: 200, data: { changed: true } });
  });

  it('exige un dispositivo activo y una clave válida', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    expect(await change(space.device('uid-x'), keyFor('n'))).toMatchObject({ status: 401, error: 'unauthorized' });
    expect(await change(guest, 'corta')).toMatchObject({ status: 400, error: 'invalid_key' });
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect(await change(guest, keyFor('n'))).toMatchObject({ status: 403, error: 'access_revoked' });
  });
});

describe('escritorio contra el espacio', () => {
  it('el servicio de espacios lleva la clave nueva con el dispositivo y lee los avisos', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const accountId = guest.uid;
    expect(guest.service.hasDevice(accountId, ORIGIN)).toBe(true);
    expect(await guest.service.updateCredential(accountId, ORIGIN, keyFor('nueva'))).toEqual({ ok: true, changed: true });
    expect(await guest.service.updateCredential(accountId, ORIGIN, keyFor('nueva'))).toEqual({ ok: true, changed: false });

    const { token } = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data;
    await space.device('uid-ajeno').request('POST', '/v1/auth/reset', { token, key: keyFor('tomada') });
    const laptop = space.device('uid-a-laptop');
    const signedIn = await laptop.service.login(laptop.uid, { workerUrl: ORIGIN, email: 'a@example.com', key: keyFor('tomada') });
    expect(signedIn.notices).toEqual([{
      id: expect.any(String), kind: 'password_reset', createdAt: expect.any(Number), thisDevice: false,
      by: { email: 'organiza@example.com', displayName: 'Organizadora' },
    }]);
    // El dispositivo anterior quedó cerrado por el restablecimiento.
    expect(await guest.service.updateCredential(accountId, ORIGIN, keyFor('otra'))).toMatchObject({ ok: false, error: 'access_revoked' });
  });
});

describe('avisos de la cuenta', () => {
  it('quien organiza restablece la contraseña: la persona lo ve al entrar desde su equipo, con fecha y autor', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const { token } = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data;
    // Quien usa el enlace (aquí, otro equipo) recibe el aviso marcado como propio.
    const used = await space.device('uid-owner-pc').request('POST', '/v1/auth/reset', { token, key: keyFor('tomada') });
    expect(used.data.notices).toEqual([expect.objectContaining({ kind: 'password_reset', thisDevice: true })]);
    const signedIn = await space.login(space.device('uid-a-pc'), 'a@example.com', keyFor('tomada'));
    expect(signedIn.data.notices).toEqual([{
      id: expect.any(String), kind: 'password_reset', createdAt: expect.any(Number),
      by: { email: 'organiza@example.com', displayName: 'Organizadora' }, thisDevice: false,
    }]);
    // Al salir del espacio se borran.
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect(space.database.rows('SELECT * FROM account_notices')).toEqual([]);
  });

  it('se descartan pasados 90 días', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner, 'a@example.com');
    const { token } = (await owner.request('POST', `/v1/members/${guest.memberId}/password-reset`)).data;
    await space.device('uid-p').request('POST', '/v1/auth/reset', { token, key: keyFor('n') });
    space.database.exec('UPDATE account_notices SET created_at = created_at - 91 * 86400');
    expect((await space.login(space.device('uid-q'), 'a@example.com', keyFor('n'))).data.notices).toEqual([]);
    expect(space.database.rows('SELECT * FROM account_notices')).toEqual([]);
  });
});
