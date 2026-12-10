/**
 * Identidad de la app de escritorio: token local firmado por el proceso
 * principal de Electron en vez de cookie de Better Auth (lib/desktop-auth.ts).
 * Los tokens se firman con el mismo módulo que usa Electron.
 */
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, propertyAccess, user } from '../src/db/schema.js';
import { resetDesktopKeyCache } from '../src/lib/desktop-token.js';
import { buildServer, resolveListenHost } from '../src/server.js';

const { signSessionToken } = createRequire(import.meta.url)('../../desktop/src/identity-crypto.cjs') as {
  signSessionToken: (key: KeyObject, account: { email: string; displayName: string | null }, now?: number) => string;
};

const local = generateKeyPairSync('ed25519');
const attacker = generateKeyPairSync('ed25519');
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

/** Token como el de Electron, con campos alterables para los casos de rechazo. */
function token(
  claims: Record<string, unknown> = {},
  { header = {}, key = local.privateKey }: { header?: Record<string, unknown>; key?: KeyObject } = {}
): string {
  const now = Math.floor(Date.now() / 1000);
  const email = typeof claims.email === 'string' ? claims.email : 'escritorio@ejemplo.com';
  const body = `${encode({ alg: 'EdDSA', typ: 'gtm-agent-local+jwt', ...header })}.${encode({
    iss: 'gtm-agent-desktop',
    sub: sha256Hex(email),
    email,
    name: null,
    iat: now,
    exp: now + 600,
    ...claims,
  })}`;
  return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
}

const bearer = (value: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${value}`, ...extra });
const getSession = (headers: Record<string, string>) =>
  buildServer().inject({ method: 'GET', url: '/api/desktop/session', headers });

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-identidad-'));
  await mkdir(path.join(directory, 'identity'));
  await writeFile(
    path.join(directory, 'identity', 'session-public.jwk'),
    JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: local.publicKey.export({ format: 'jwk' }).x })
  );
});
beforeEach(() => {
  resetDesktopKeyCache();
  vi.stubEnv('GTM_AGENT_DESKTOP_AUTH', 'enabled');
  vi.stubEnv('GTM_AGENT_DATA_DIR', directory);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('alta y mapeo por correo', () => {
  it('crea usuario y organización personal una sola vez, aun con requests simultáneos', async () => {
    const headers = bearer(signSessionToken(local.privateKey, { email: 'nueva@ejemplo.com', displayName: 'Nueva Persona' }));
    const app = buildServer();
    const responses = await Promise.all(
      [1, 2, 3].map(() => app.inject({ method: 'GET', url: '/api/desktop/session', headers }))
    );

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200]);
    const body = responses[0]!.json();
    expect(body).toMatchObject({ email: 'nueva@ejemplo.com', organizations: [{ role: 'owner', name: 'Mi organización' }] });
    expect(body.activeOrganizationId).toBe(body.organizations[0].id);

    const users = await db.select().from(user).where(eq(user.email, 'nueva@ejemplo.com'));
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: body.userId, name: 'Nueva Persona', emailVerified: true });
    expect(await db.select().from(member).where(eq(member.userId, body.userId))).toHaveLength(1);
  });

  it('reutiliza el usuario local existente con ese correo y lo marca verificado', async () => {
    await db.insert(user).values({ id: 'previo', name: 'Previo', email: 'previo@ejemplo.com' });

    const response = await getSession(bearer(token({ email: 'previo@ejemplo.com' })));

    expect(response.json()).toMatchObject({ userId: 'previo' });
    const [row] = await db.select().from(user).where(eq(user.id, 'previo'));
    expect(row!.emailVerified).toBe(true);
  });

  it('authorize() sigue aplicando el rol por propiedad y la organización elegida', async () => {
    const headers = bearer(token({ email: 'roles@ejemplo.com' }));
    const { userId, activeOrganizationId } = (await getSession(headers)).json();
    await db.insert(gtmProperties).values({
      alias: 'desktop-prop',
      accountId: 'acc-desktop',
      containerId: 'cont-desktop',
      credentialsRef: 'ref',
      organizationId: activeOrganizationId,
    });
    await db.insert(propertyAccess).values({
      id: randomUUID(),
      propertyAlias: 'desktop-prop',
      organizationId: activeOrganizationId,
      userId,
      role: 'viewer',
      createdAt: new Date(),
    });
    const otherOrg = randomUUID();
    await db.insert(organization).values({ id: otherOrg, name: 'Otra', slug: otherOrg, createdAt: new Date(Date.now() + 1000) });
    await db.insert(member).values({ id: randomUUID(), organizationId: otherOrg, userId, role: 'member', createdAt: new Date(Date.now() + 1000) });
    const app = buildServer();
    const url = '/api/properties/desktop-prop/publish-history';

    expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(200);
    const asOtherOrg = { ...headers, 'x-gtm-agent-organization': otherOrg };
    expect((await app.inject({ method: 'GET', url, headers: asOtherOrg })).statusCode).toBe(401);
    const publish = await app.inject({
      method: 'POST',
      url: '/api/properties/desktop-prop/publish',
      headers,
      payload: { containerVersionId: 'v1' },
    });
    expect(publish.statusCode).toBe(401);
  });

  it('rechaza una organización de la que no es miembro', async () => {
    const response = await getSession(bearer(token(), { 'x-gtm-agent-organization': 'ajena' }));
    expect(response.statusCode).toBe(401);
  });
});

describe('tokens rechazados', () => {
  const now = Math.floor(Date.now() / 1000);
  it.each([
    ['emisor ajeno', () => token({ iss: 'otra-app' })],
    ['vencido', () => token({ iat: now - 700, exp: now - 100 })],
    ['emitido en el futuro', () => token({ iat: now + 600, exp: now + 1200 })],
    ['vida mayor a 10 minutos', () => token({ exp: now + 3600 })],
    ['sub que no es el hash del correo', () => token({ sub: sha256Hex('otra@ejemplo.com') })],
    ['correo sin normalizar', () => token({ email: 'Mayus@Ejemplo.com', sub: sha256Hex('Mayus@Ejemplo.com') })],
    ['sin correo', () => token({ email: undefined, sub: sha256Hex('escritorio@ejemplo.com') })],
    ['firmado con otra clave', () => token({}, { key: attacker.privateKey })],
    ['algoritmo none', () => token({}, { header: { alg: 'none' } })],
    ['algoritmo RS256', () => token({}, { header: { alg: 'RS256' } })],
    ['otro tipo', () => token({}, { header: { typ: 'JWT' } })],
    ['basura', () => 'a.b.c'],
  ])('%s responde 401 sin crear usuarios', async (_name, build) => {
    const before = await db.select().from(user);
    const response = await getSession(bearer(build()));
    expect(response.statusCode).toBe(401);
    expect(await db.select().from(user)).toHaveLength(before.length);
  });

  it('acepta la diferencia de reloj de hasta 60 segundos', async () => {
    expect((await getSession(bearer(token({ iat: now - 630, exp: now - 30 }))))).toMatchObject({ statusCode: 200 });
  });

  it('sin encabezado Authorization responde 401 y una cookie no alcanza', async () => {
    expect((await getSession({})).statusCode).toBe(401);
    expect((await getSession({ cookie: 'better-auth.session_token=cualquiera' })).statusCode).toBe(401);
  });

  it('sin la clave pública de este equipo responde 401', async () => {
    vi.stubEnv('GTM_AGENT_DATA_DIR', path.join(directory, 'no-existe'));
    expect((await getSession(bearer(token()))).statusCode).toBe(401);
  });

  it('una clave pública rotada invalida los tokens anteriores', async () => {
    const other = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-identidad-'));
    await mkdir(path.join(other, 'identity'));
    await writeFile(
      path.join(other, 'identity', 'session-public.jwk'),
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: attacker.publicKey.export({ format: 'jwk' }).x })
    );
    vi.stubEnv('GTM_AGENT_DATA_DIR', other);
    try {
      expect((await getSession(bearer(token()))).statusCode).toBe(401);
      expect((await getSession(bearer(token({}, { key: attacker.privateKey })))).statusCode).toBe(200);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('solo este equipo', () => {
  it.each(['https://sitio-ajeno.com', 'null', 'http://localhost:9999'])('rechaza Origin %s', async (origin) => {
    const response = await getSession(bearer(token(), { origin }));
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('FORBIDDEN_ORIGIN');
  });

  it('acepta el origen de la interfaz (APP_BASE_URL)', async () => {
    vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3011');
    const response = await getSession(bearer(token(), { origin: 'http://127.0.0.1:3011' }));
    expect(response.statusCode).toBe(200);
  });

  it('rechaza un Host que no es local (DNS rebinding)', async () => {
    const response = await getSession(bearer(token(), { host: 'sitio-ajeno.com' }));
    expect(response.statusCode).toBe(403);
  });

  it('desactiva el inicio de sesión web', async () => {
    const response = await buildServer().inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      payload: { email: 'web@ejemplo.com', password: 'contraseña-de-test-123', name: 'Web' },
    });
    expect(response.statusCode).toBe(401);
    expect(await db.select().from(user).where(eq(user.email, 'web@ejemplo.com'))).toHaveLength(0);
  });

  it('escucha solo en 127.0.0.1 aunque HOST diga otra cosa', () => {
    vi.stubEnv('HOST', '0.0.0.0');
    expect(resolveListenHost()).toBe('127.0.0.1');
  });
});

describe('sin GTM_AGENT_DESKTOP_AUTH todo sigue igual', () => {
  beforeEach(() => {
    vi.stubEnv('GTM_AGENT_DESKTOP_AUTH', undefined);
  });

  it('el token local no autentica, HOST se respeta y el Origin no se filtra', async () => {
    vi.stubEnv('HOST', '0.0.0.0');
    expect(resolveListenHost()).toBe('0.0.0.0');
    const response = await buildServer().inject({
      method: 'GET',
      url: '/api/properties',
      headers: bearer(token(), { origin: 'https://sitio-ajeno.com' }),
    });
    expect(response.statusCode).toBe(401);
  });
});
