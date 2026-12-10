/**
 * src/gtm/organization-google-connection.ts — la conexión de Google es DE LA
 * ORGANIZACIÓN, no del usuario (rediseño de independencia total entre
 * organizaciones, ver ARCHITECTURE.md 13.7). Mismas convenciones de mock que
 * tests/gtm.google-account-replacement.test.ts: `auth.api.getAccessToken`
 * pisado vía `importActual`, `googleapis` mockeado para no pegarle a la API
 * real de GTM.
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { account, gtmProperties, member, organization, organizationGoogleConnections, user } from '../src/db/schema.js';
import {
  getOrganizationGoogleConnection,
  resolveOrganizationGoogleCredential,
  resolveOrganizationGoogleCredentialBestEffort,
  setOrganizationGoogleConnection,
} from '../src/gtm/organization-google-connection.js';
import {
  disconnectOrganizationGoogleConnection,
  revokeAndDisconnectOrganizationProperties,
} from '../src/gtm/organization-google-connection-revoke.js';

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
const userPermissionsUpdate = vi.fn(async () => ({ data: {} }));
vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    tagmanager: vi.fn(() => ({
      accounts: {
        user_permissions: {
          list: userPermissionsList,
          update: userPermissionsUpdate,
          delete: vi.fn(),
          create: vi.fn(),
        },
      },
    })),
  },
}));

const MANAGE_USERS_SCOPE = 'https://www.googleapis.com/auth/tagmanager.manage.users';

async function seedOrg(name: string): Promise<string> {
  const id = `org-${randomUUID()}`;
  await db.insert(organization).values({ id, name, slug: id, createdAt: new Date() });
  return id;
}

async function seedUser(email = `orgconn-${randomUUID()}@ejemplo.com`): Promise<string> {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: 'Test', email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  return id;
}

async function addMember(
  organizationId: string,
  userId: string,
  role: 'owner' | 'admin' | 'member' = 'admin'
): Promise<void> {
  await db.insert(member).values({ id: `member-${randomUUID()}`, organizationId, userId, role, createdAt: new Date() });
}

async function seedGoogleAccount(
  userId: string,
  googleSub: string,
  scope: string = MANAGE_USERS_SCOPE,
  providerId = 'gtm-org-admin'
): Promise<string> {
  const id = `acc-${randomUUID()}`;
  await db
    .insert(account)
    .values({ id, accountId: googleSub, providerId, userId, scope, createdAt: new Date(), updatedAt: new Date() });
  return id;
}

describe('setOrganizationGoogleConnection / getOrganizationGoogleConnection', () => {
  it('upsert: conectar dos veces para la misma organización actualiza la fila, no la duplica', async () => {
    const orgId = await seedOrg('Org upsert');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId1 = await seedGoogleAccount(adminId, `sub-${randomUUID()}`);
    const accountId2 = await seedGoogleAccount(adminId, `sub-${randomUUID()}`);

    await setOrganizationGoogleConnection(orgId, { accountId: accountId1, connectedByUserId: adminId });
    const result = await setOrganizationGoogleConnection(orgId, { accountId: accountId2, connectedByUserId: adminId });

    expect(result.accountId).toBe(accountId2);
    const rows = await db
      .select()
      .from(organizationGoogleConnections)
      .where(eq(organizationGoogleConnections.organizationId, orgId));
    expect(rows).toHaveLength(1);
  });

  it('rechaza una cuenta de Google sin el scope tagmanager.manage.users', async () => {
    const orgId = await seedOrg('Org sin scope');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`, 'openid email');

    await expect(
      setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: adminId })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('control de duplicados: la MISMA identidad de Google no puede ser la conexión de 2 organizaciones — mensaje amigable antes del UNIQUE', async () => {
    const orgA = await seedOrg('Org A duplicado');
    const orgB = await seedOrg('Org B duplicado');
    const adminId = await seedUser();
    await addMember(orgA, adminId);
    await addMember(orgB, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-compartido-${randomUUID()}`);

    await setOrganizationGoogleConnection(orgA, { accountId, connectedByUserId: adminId });

    await expect(
      setOrganizationGoogleConnection(orgB, { accountId, connectedByUserId: adminId })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('ya está conectada a otra organización'),
    });
  });

  it('control de duplicados: 2 filas `account` DISTINTAS con el mismo account.accountId (la misma persona re-vinculada) también se rechazan', async () => {
    const orgA = await seedOrg('Org A revinculada');
    const orgB = await seedOrg('Org B revinculada');
    const adminId = await seedUser();
    await addMember(orgA, adminId);
    await addMember(orgB, adminId);
    const sameGoogleSub = `sub-revinculado-${randomUUID()}`;
    const firstAccountId = await seedGoogleAccount(adminId, sameGoogleSub);
    const secondAccountId = await seedGoogleAccount(adminId, sameGoogleSub); // misma identidad real, fila `account` nueva

    await setOrganizationGoogleConnection(orgA, { accountId: firstAccountId, connectedByUserId: adminId });

    await expect(
      setOrganizationGoogleConnection(orgB, { accountId: secondAccountId, connectedByUserId: adminId })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('devuelve null si la organización todavía no conectó Google', async () => {
    const orgId = await seedOrg('Org sin conectar');
    await expect(getOrganizationGoogleConnection(orgId)).resolves.toBeNull();
  });

  it('connectedByIsMember: false si quien conectó ya no es miembro de la organización', async () => {
    const orgId = await seedOrg('Org miembro se va');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`);
    await setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: adminId });

    await db.delete(member).where(eq(member.userId, adminId));

    const connection = await getOrganizationGoogleConnection(orgId);
    expect(connection!.connectedByIsMember).toBe(false);
  });
});

describe('resolveOrganizationGoogleCredential', () => {
  it('lanza VALIDATION_ERROR si la organización no tiene conexión', async () => {
    const orgId = await seedOrg('Org sin credencial');
    await expect(resolveOrganizationGoogleCredential(orgId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('lanza VALIDATION_ERROR sin organizationId (sin organización activa)', async () => {
    await expect(resolveOrganizationGoogleCredential(null)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  // Timeout explícito más largo que el default (5000ms) — mismo motivo que
  // tests/gtm.google-account-replacement.test.ts: Better Auth real (solo
  // getAccessToken mockeado) bajo la suite completa corriendo en paralelo
  // puede superar los 5000ms sin ser un hang real.
  it('pide el token con el userId DUEÑO de la fila account, no uno arbitrario — el admin en sesión puede no ser quien conectó', async () => {
    const orgId = await seedOrg('Org credencial ajena');
    const connectorId = await seedUser();
    const otherAdminId = await seedUser();
    await addMember(orgId, connectorId);
    await addMember(orgId, otherAdminId);
    const accountId = await seedGoogleAccount(connectorId, `sub-${randomUUID()}`);
    await setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: connectorId });
    getAccessToken.mockClear();
    getAccessToken.mockResolvedValueOnce({ accessToken: 'token-de-la-organizacion' });

    const credential = await resolveOrganizationGoogleCredential(orgId);

    expect(credential).toEqual({ source: 'oauth', accessToken: 'token-de-la-organizacion', accountId });
    expect(getAccessToken).toHaveBeenCalledWith({ body: { accountId, userId: connectorId } });
  }, 20000);
});

describe('resolveOrganizationGoogleCredentialBestEffort', () => {
  it('degrada a service_account en vez de lanzar cuando no hay conexión', async () => {
    const orgId = await seedOrg('Org best effort');
    await expect(resolveOrganizationGoogleCredentialBestEffort(orgId)).resolves.toEqual({ source: 'service_account' });
  });
});

describe('revokeAndDisconnectOrganizationProperties', () => {
  // Timeout explícito: resuelve la credencial vía Better Auth real (getAccessToken
  // mockeado) para cada una de las 2 propiedades — bajo la suite completa
  // corriendo en paralelo puede superar los 5000ms sin ser un hang real.
  it('revoca en GTM las dos Service Accounts sobre cada propiedad conectada y las marca desconectadas', async () => {
    const orgId = await seedOrg('Org revocar');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`);
    await setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: adminId });
    const alias1 = `prop-revocar-1-${randomUUID()}`;
    const alias2 = `prop-revocar-2-${randomUUID()}`;
    await db.insert(gtmProperties).values([
      {
        alias: alias1,
        accountId: `gtm-acc-${alias1}`,
        containerId: `cont-${alias1}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
      {
        alias: alias2,
        accountId: `gtm-acc-${alias2}`,
        containerId: `cont-${alias2}`,
        credentialsRef: 'default',
        organizationId: orgId,
      },
    ]);
    userPermissionsList.mockClear();

    const result = await revokeAndDisconnectOrganizationProperties(orgId);

    expect(result.disconnected.sort()).toEqual([alias1, alias2].sort());
    expect(userPermissionsList).toHaveBeenCalled();
    const rows = await db.select().from(gtmProperties).where(eq(gtmProperties.organizationId, orgId));
    expect(rows.every((r) => r.disconnectedAt !== null)).toBe(true);
  }, 20000);

  it('nunca toca propiedades de OTRA organización', async () => {
    const orgA = await seedOrg('Org A revocar acotado');
    const orgB = await seedOrg('Org B revocar acotado');
    const adminId = await seedUser();
    await addMember(orgA, adminId);
    await addMember(orgB, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`);
    await setOrganizationGoogleConnection(orgA, { accountId, connectedByUserId: adminId });
    const aliasA = `prop-org-a-${randomUUID()}`;
    const aliasB = `prop-org-b-${randomUUID()}`;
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

    await revokeAndDisconnectOrganizationProperties(orgA);

    const [propB] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, aliasB));
    expect(propB!.disconnectedAt).toBeNull();
  });
});

describe('disconnectOrganizationGoogleConnection', () => {
  it('borra la conexión y la fila `account` dedicada (providerId != google) si ninguna otra organización la referencia', async () => {
    const orgId = await seedOrg('Org desconectar dedicada');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`, MANAGE_USERS_SCOPE, 'gtm-org-admin');
    await setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: adminId });

    await disconnectOrganizationGoogleConnection(orgId);

    expect(
      (
        await db
          .select()
          .from(organizationGoogleConnections)
          .where(eq(organizationGoogleConnections.organizationId, orgId))
      ).length
    ).toBe(0);
    expect((await db.select().from(account).where(eq(account.id, accountId))).length).toBe(0);
  });

  it('NUNCA borra la fila `account` si su providerId es "google" (es también la identidad de LOGIN)', async () => {
    const orgId = await seedOrg('Org desconectar login');
    const adminId = await seedUser();
    await addMember(orgId, adminId);
    const accountId = await seedGoogleAccount(adminId, `sub-${randomUUID()}`, MANAGE_USERS_SCOPE, 'google');
    await setOrganizationGoogleConnection(orgId, { accountId, connectedByUserId: adminId });

    await disconnectOrganizationGoogleConnection(orgId);

    expect((await db.select().from(account).where(eq(account.id, accountId))).length).toBe(1);
  });
});
