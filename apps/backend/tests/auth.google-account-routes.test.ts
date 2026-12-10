/**
 * GET /api/auth-extra/google-account + POST .../unlink
 * (src/auth/google-account-routes.ts) — pedido explícito: "conecté por
 * casualidad la cuenta de Google equivocada, no puedo desvincularme y
 * conectar otra". El GET solo agrega poder mostrar qué cuenta está
 * conectada, decodificando el email del id_token ya guardado (sin llamar a
 * la API de Google en vivo). El POST de desvincular NO pasa directo por el
 * endpoint genérico de better-auth — revoca antes el acceso real en GTM de
 * toda propiedad que dependía de esa cuenta (`grantedViaAccountId`), igual
 * que `handleGoogleAccountReplaced` (gtm.google-account-replacement.test.ts),
 * o el borrado de la fila `account` chocaría contra esa foreign key.
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { account, gtmProperties, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const getAccessToken = vi.fn();
vi.mock('../src/auth/auth.js', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/auth.js')>('../src/auth/auth.js');
  return {
    ...actual,
    auth: {
      ...actual.auth,
      api: { ...actual.auth.api, getAccessToken: (...args: unknown[]) => getAccessToken(...args) },
    },
  };
});
getAccessToken.mockResolvedValue({ accessToken: 'fake-access-token' });

const userPermissionsList = vi.fn(async () => ({ data: { userPermission: [] } }));
vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    tagmanager: vi.fn(() => ({
      accounts: { user_permissions: { list: userPermissionsList, update: vi.fn(), delete: vi.fn(), create: vi.fn() } },
    })),
  },
}));

function fakeIdToken(email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ email, sub: 'google-sub-123' })).toString('base64url');
  return `${header}.${payload}.`;
}

async function signUpAndGetCookie(email: string): Promise<{ cookie: string; userId: string }> {
  const app = buildServer();
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { 'content-type': 'application/json' },
    payload: {
      email,
      password: 'contraseña-de-test-123',
      name: 'Test',
      username: `user_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    },
  });
  const setCookie = response.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const [sessionUser] = await db.select().from(user).where(eq(user.email, email));
  return { cookie: cookieHeader!.split(';')[0]!, userId: sessionUser!.id };
}

describe('GET /api/auth-extra/google-account', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/auth-extra/google-account' });
    expect(response.statusCode).toBe(401);
  });

  it('sin cuenta de Google vinculada, devuelve connected: false', async () => {
    const { cookie } = await signUpAndGetCookie(`sin-google-${randomUUID()}@ejemplo.com`);
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/auth-extra/google-account', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ connected: false });
  });

  it('con cuenta de Google vinculada, decodifica el email del id_token guardado', async () => {
    const { cookie, userId } = await signUpAndGetCookie(`con-google-${randomUUID()}@ejemplo.com`);
    const googleEmail = 'admin-gtm@empresa.com';
    await db.insert(account).values({
      id: `acc-google-${randomUUID()}`,
      accountId: 'google-sub-123',
      providerId: 'google',
      userId,
      idToken: fakeIdToken(googleEmail),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/auth-extra/google-account', headers: { cookie } });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.connected).toBe(true);
    expect(body.email).toBe(googleEmail);
    expect(typeof body.accountId).toBe('string');
  });

  it('con cuenta de Google vinculada pero sin id_token (o corrupto), devuelve email: null en vez de fallar', async () => {
    const { cookie, userId } = await signUpAndGetCookie(`google-sin-idtoken-${randomUUID()}@ejemplo.com`);
    await db.insert(account).values({
      id: `acc-google-${randomUUID()}`,
      accountId: 'google-sub-456',
      providerId: 'google',
      userId,
      idToken: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/auth-extra/google-account', headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(expect.objectContaining({ connected: true, email: null }));
  });
});

describe('POST /api/auth-extra/google-account/unlink', () => {
  const ORG_ID = 'org-unlink-test';

  async function seedOrg(): Promise<void> {
    await db
      .insert(organization)
      .values({ id: ORG_ID, name: 'Org unlink', slug: `${ORG_ID}-${randomUUID()}`, createdAt: new Date() })
      .onConflictDoNothing();
  }

  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { 'content-type': 'application/json' },
      payload: { accountId: 'no-importa' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza desvincular una cuenta que no pertenece a la sesión', async () => {
    const { cookie } = await signUpAndGetCookie(`unlink-ajena-${randomUUID()}@ejemplo.com`);
    const { userId: otroUserId } = await signUpAndGetCookie(`unlink-otro-dueno-${randomUUID()}@ejemplo.com`);
    const ajenaAccountId = `acc-ajena-${randomUUID()}`;
    await db.insert(account).values({
      id: ajenaAccountId,
      accountId: 'google-sub-ajena',
      providerId: 'google',
      userId: otroUserId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { accountId: ajenaAccountId },
    });

    expect(response.statusCode).toBe(400);
    const [stillThere] = await db.select().from(account).where(eq(account.id, ajenaAccountId));
    expect(stillThere).toBeDefined();
  });

  it('sin ninguna propiedad dependiente: revoca (nada que revocar) y borra la fila account', async () => {
    const { cookie, userId } = await signUpAndGetCookie(`unlink-sin-propiedades-${randomUUID()}@ejemplo.com`);
    const accountId = `acc-sin-props-${randomUUID()}`;
    await db.insert(account).values({
      id: accountId,
      accountId: 'google-sub-sin-props',
      providerId: 'google',
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { accountId },
    });

    expect(response.statusCode).toBe(200);
    const [row] = await db.select().from(account).where(eq(account.id, accountId));
    expect(row).toBeUndefined();
  });

  it('con propiedades que dependían de esa cuenta: revoca en GTM, las desconecta, y RECIÉN AHÍ borra la cuenta sin chocar contra la foreign key', async () => {
    await seedOrg();
    const { cookie, userId } = await signUpAndGetCookie(`unlink-con-propiedades-${randomUUID()}@ejemplo.com`);
    const accountId = `acc-con-props-${randomUUID()}`;
    await db.insert(account).values({
      id: accountId,
      accountId: 'google-sub-con-props',
      providerId: 'google',
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const alias = `sitio-unlink-${randomUUID()}`;
    await db.insert(gtmProperties).values({
      alias,
      accountId: 'gtm-acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      grantedViaAccountId: accountId,
    });
    userPermissionsList.mockClear();

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { accountId },
    });

    expect(response.statusCode).toBe(200);
    expect(userPermissionsList).toHaveBeenCalled();

    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).not.toBeNull();
    expect(propertyRow!.grantedViaAccountId).toBeNull();

    const [accountRow] = await db.select().from(account).where(eq(account.id, accountId));
    expect(accountRow).toBeUndefined();
  });

  it('acotado a la organización activa: propiedades de OTRA organización del usuario quedan conectadas', async () => {
    await seedOrg();
    const orgAjenaId = `org-unlink-ajena-${randomUUID()}`;
    await db
      .insert(organization)
      .values({ id: orgAjenaId, name: 'Org unlink ajena', slug: orgAjenaId, createdAt: new Date() });

    const { cookie, userId } = await signUpAndGetCookie(`unlink-multi-org-${randomUUID()}@ejemplo.com`);
    await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, userId));

    const accountId = `acc-multi-org-${randomUUID()}`;
    await db
      .insert(account)
      .values({
        id: accountId,
        accountId: 'google-sub-multi-org',
        providerId: 'google',
        userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    const aliasOrgActiva = `sitio-unlink-org-activa-${randomUUID()}`;
    const aliasOrgAjena = `sitio-unlink-org-ajena-${randomUUID()}`;
    await db
      .insert(gtmProperties)
      .values({
        alias: aliasOrgActiva,
        accountId: 'gtm-acc-org-activa',
        containerId: 'cont-org-activa',
        credentialsRef: 'default',
        organizationId: ORG_ID,
        grantedViaAccountId: accountId,
      });
    await db
      .insert(gtmProperties)
      .values({
        alias: aliasOrgAjena,
        accountId: 'gtm-acc-org-ajena',
        containerId: 'cont-org-ajena',
        credentialsRef: 'default',
        organizationId: orgAjenaId,
        grantedViaAccountId: accountId,
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { accountId },
    });

    expect(response.statusCode).toBe(200);
    const [propOrgActiva] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasOrgActiva));
    expect(propOrgActiva!.disconnectedAt).not.toBeNull();
    const [propOrgAjena] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasOrgAjena));
    expect(propOrgAjena!.disconnectedAt).toBeNull();
    expect(propOrgAjena!.grantedViaAccountId).toBeNull();
  });

  it('rechaza ANTES de tocar nada si es la única forma de iniciar sesión', async () => {
    // Sin este pre-chequeo, better-auth rechazaba DESPUÉS de revocar: la cuenta
    // seguía vinculada pero todas las propiedades quedaban desconectadas y sin
    // acceso de las Service Accounts en GTM (estado a medio camino real,
    // auditoría 2026-09-18). El conteo es el mismo que hace better-auth: todas
    // las cuentas del usuario, sin importar el provider.
    await seedOrg();
    const { cookie, userId } = await signUpAndGetCookie(`unlink-unica-${randomUUID()}@ejemplo.com`);
    const accountId = `acc-unica-${randomUUID()}`;
    await db.insert(account).values({
      id: accountId,
      accountId: 'google-sub-unica',
      providerId: 'google',
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // El sign-up dejó la cuenta de credencial (email+contraseña): se borra para
    // que la de Google quede como la única del usuario.
    await db.delete(account).where(and(eq(account.userId, userId), ne(account.id, accountId)));

    const alias = `sitio-unlink-unica-${randomUUID()}`;
    await db.insert(gtmProperties).values({
      alias,
      accountId: 'gtm-acc-unica',
      containerId: 'cont-unica',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      grantedViaAccountId: accountId,
    });
    userPermissionsList.mockClear();

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/google-account/unlink',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { accountId },
    });

    expect(response.statusCode).toBe(400);
    expect(userPermissionsList).not.toHaveBeenCalled();

    const [accountRow] = await db.select().from(account).where(eq(account.id, accountId));
    expect(accountRow).toBeDefined();
    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).toBeNull();
    expect(propertyRow!.grantedViaAccountId).toBe(accountId);
  });
});
