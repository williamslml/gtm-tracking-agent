/**
 * src/gtm/organization-google-connection-routes.ts — las 4 rutas de
 * /api/organizations/active/google-connection*. Mismo patrón de sesión real
 * (sign-up/email + buildServer()) que gtm.property-lifecycle-routes.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { account, gtmProperties, member, organization, session, user } from '../src/db/schema.js';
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

const MANAGE_USERS_SCOPE = 'https://www.googleapis.com/auth/tagmanager.manage.users';

async function loginAs(email: string): Promise<{ cookie: string; userId: string }> {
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

async function makeOrgAdmin(
  userId: string,
  organizationId: string,
  role: 'owner' | 'admin' | 'member' = 'admin'
): Promise<void> {
  await db.update(session).set({ activeOrganizationId: organizationId }).where(eq(session.userId, userId));
  await db.insert(member).values({ id: `member-${randomUUID()}`, organizationId, userId, role, createdAt: new Date() });
}

async function seedOrg(name: string): Promise<string> {
  const id = `org-routes-conn-${randomUUID()}`;
  await db.insert(organization).values({ id, name, slug: id, createdAt: new Date() });
  return id;
}

describe('GET /api/organizations/active/google-connection', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/organizations/active/google-connection' });
    expect(response.statusCode).toBe(401);
  });

  it('sin organización activa, connected: false', async () => {
    const { cookie } = await loginAs(`org-conn-sin-org-${randomUUID()}@ejemplo.com`);
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ connected: false });
  });

  it('un member (no admin) también puede leer el estado de la conexión', async () => {
    const orgId = await seedOrg('Org GET member');
    const { cookie, userId } = await loginAs(`org-conn-member-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'member');

    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ connected: false });
  });
});

describe('POST /api/organizations/active/google-connection', () => {
  it('rechaza a un member (necesita admin+)', async () => {
    const orgId = await seedOrg('Org POST member');
    const { cookie, userId } = await loginAs(`org-conn-post-member-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'member');

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('rechaza si el admin no tiene ninguna cuenta de Google conectada', async () => {
    const orgId = await seedOrg('Org POST sin cuenta');
    const { cookie, userId } = await loginAs(`org-conn-post-sin-cuenta-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'admin');

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(400);
  });

  it('reclama la cuenta de Google más reciente del admin para la organización activa', async () => {
    const orgId = await seedOrg('Org POST reclama');
    const { cookie, userId } = await loginAs(`org-conn-post-ok-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'admin');
    const accountId = `acc-org-conn-${randomUUID()}`;
    await db
      .insert(account)
      .values({
        id: accountId,
        accountId: `sub-${randomUUID()}`,
        providerId: 'gtm-org-admin',
        userId,
        scope: MANAGE_USERS_SCOPE,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ accountId, connectedByUserId: userId });

    const statusResponse = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });
    expect(statusResponse.json()).toMatchObject({ connected: true, hasManageUsersScope: true });
  });
});

describe('DELETE /api/organizations/active/google-connection', () => {
  it('rechaza a un member', async () => {
    const orgId = await seedOrg('Org DELETE member');
    const { cookie, userId } = await loginAs(`org-conn-delete-member-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'member');

    const app = buildServer();
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('el test que le da sentido a todo esto: desconectar la organización A no toca las propiedades de la organización B, aunque comparta el mismo admin', async () => {
    const orgA = await seedOrg('Org A independiente');
    const orgB = await seedOrg('Org B independiente');
    const { cookie, userId } = await loginAs(`org-conn-independiente-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgA, 'admin');
    await db
      .insert(member)
      .values({ id: `member-${randomUUID()}`, organizationId: orgB, userId, role: 'admin', createdAt: new Date() });

    const accountA = `acc-org-a-${randomUUID()}`;
    const accountB = `acc-org-b-${randomUUID()}`;
    await db
      .insert(account)
      .values([
        {
          id: accountA,
          accountId: `sub-a-${randomUUID()}`,
          providerId: 'gtm-org-admin',
          userId,
          scope: MANAGE_USERS_SCOPE,
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        },
      ]);

    const app = buildServer();
    // Conecta la organización A con esa cuenta.
    await app.inject({ method: 'POST', url: '/api/organizations/active/google-connection', headers: { cookie } });

    // Cambia a la organización B, conecta una cuenta DISTINTA.
    await db.update(session).set({ activeOrganizationId: orgB }).where(eq(session.userId, userId));
    await db
      .insert(account)
      .values({
        id: accountB,
        accountId: `sub-b-${randomUUID()}`,
        providerId: 'gtm-org-admin',
        userId,
        scope: MANAGE_USERS_SCOPE,
        createdAt: new Date('2026-02-01'),
        updatedAt: new Date('2026-02-01'),
      });
    await app.inject({ method: 'POST', url: '/api/organizations/active/google-connection', headers: { cookie } });

    const aliasA = `prop-independiente-a-${randomUUID()}`;
    const aliasB = `prop-independiente-b-${randomUUID()}`;
    await db.insert(gtmProperties).values([
      {
        alias: aliasA,
        accountId: `gtm-acc-${aliasA}`,
        containerId: `cont-${aliasA}`,
        credentialsRef: 'default',
        organizationId: orgA,
      },
      {
        alias: aliasB,
        accountId: `gtm-acc-${aliasB}`,
        containerId: `cont-${aliasB}`,
        credentialsRef: 'default',
        organizationId: orgB,
      },
    ]);

    // Vuelve a la organización A y la desconecta.
    await db.update(session).set({ activeOrganizationId: orgA }).where(eq(session.userId, userId));
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ disconnected: [aliasA] });
    const [propA] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasA));
    const [propB] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasB));
    expect(propA!.disconnectedAt).not.toBeNull();
    expect(propB!.disconnectedAt).toBeNull(); // la organización B sigue intacta

    // La organización B sigue con su propia conexión, sin verse afectada.
    await db.update(session).set({ activeOrganizationId: orgB }).where(eq(session.userId, userId));
    const statusB = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/google-connection',
      headers: { cookie },
    });
    expect(statusB.json()).toMatchObject({ connected: true, providerId: 'gtm-org-admin' });
  });
});

describe('GET /api/organizations/active/google-connection/dependent-properties', () => {
  it('devuelve solo las propiedades conectadas de la organización activa', async () => {
    const orgId = await seedOrg('Org dependent-properties');
    const { cookie, userId } = await loginAs(`org-conn-dep-${randomUUID()}@ejemplo.com`);
    await makeOrgAdmin(userId, orgId, 'admin');
    const aliasConectada = `prop-dep-conectada-${randomUUID()}`;
    const aliasDesconectada = `prop-dep-desconectada-${randomUUID()}`;
    await db.insert(gtmProperties).values([
      {
        alias: aliasConectada,
        accountId: `gtm-acc-${aliasConectada}`,
        containerId: `cont-${aliasConectada}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
      {
        alias: aliasDesconectada,
        accountId: `gtm-acc-${aliasDesconectada}`,
        containerId: `cont-${aliasDesconectada}`,
        credentialsRef: 'default',
        organizationId: orgId,
        disconnectedAt: new Date(),
      },
    ]);

    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/google-connection/dependent-properties',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([{ alias: aliasConectada }]);
  });
});
