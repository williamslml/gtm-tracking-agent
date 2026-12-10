/**
 * src/auth/unverified-account-cleanup.ts — pedido explícito: "si no confirma
 * el correo en 7 días se borra la cuenta". Cubre las 3 referencias que no
 * cascadean solas al borrar un `user` (ver el comentario largo del archivo
 * bajo prueba): cuenta de Google con propiedades dependientes,
 * organizaciones de las que es único miembro, y organizaciones compartidas.
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  account,
  gtmProperties,
  member,
  organization,
  organizationGoogleConnections,
  propertyAccess,
  session,
  user,
} from '../src/db/schema.js';
import {
  deleteExpiredUnverifiedAccounts,
  deleteUnverifiedUser,
  UNVERIFIED_ACCOUNT_RETENTION_DAYS,
} from '../src/auth/unverified-account-cleanup.js';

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

async function seedUser(
  overrides: { emailVerified?: boolean; createdAt?: Date } = {}
): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `sin-confirmar-${randomUUID()}@ejemplo.com`;
  await db.insert(user).values({
    id,
    name: 'Test',
    email,
    emailVerified: overrides.emailVerified ?? false,
    createdAt: overrides.createdAt ?? new Date(),
    updatedAt: new Date(),
  });
  return { id, email };
}

async function seedOrg(name: string): Promise<string> {
  const id = `org-${randomUUID()}`;
  await db.insert(organization).values({ id, name, slug: id, createdAt: new Date() });
  return id;
}

async function addMember(organizationId: string, userId: string): Promise<void> {
  await db
    .insert(member)
    .values({ id: `member-${randomUUID()}`, organizationId, userId, role: 'owner', createdAt: new Date() });
}

describe('deleteUnverifiedUser', () => {
  it('borra al usuario y su sesión cascadea sola', async () => {
    const { id: userId } = await seedUser();
    await db.insert(session).values({
      id: `sess-${randomUUID()}`,
      token: `tok-${randomUUID()}`,
      userId,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await deleteUnverifiedUser(userId);

    expect((await db.select().from(user).where(eq(user.id, userId))).length).toBe(0);
    expect((await db.select().from(session).where(eq(session.userId, userId))).length).toBe(0);
  });

  it('si es el ÚNICO miembro de una organización, la borra entera (propertyAccess incluido) y desvincula sus propiedades sin borrarlas', async () => {
    const { id: userId } = await seedUser();
    const orgId = await seedOrg('Org solo-mío');
    await addMember(orgId, userId);
    const alias = `sitio-solo-${randomUUID()}`;
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: `acc-${alias}`,
        containerId: `c-${alias}`,
        credentialsRef: 'default',
        organizationId: orgId,
      });
    await db
      .insert(propertyAccess)
      .values({
        id: `pa-${randomUUID()}`,
        propertyAlias: alias,
        organizationId: orgId,
        userId,
        role: 'admin',
        createdAt: new Date(),
      });

    await deleteUnverifiedUser(userId);

    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(0);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.organizationId, orgId))).length).toBe(0);
    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow).toBeDefined();
    expect(propertyRow!.organizationId).toBeNull();
  });

  it('si comparte la organización con alguien más, solo le saca el acceso a él — la organización y el otro miembro siguen', async () => {
    const { id: userId } = await seedUser();
    const { id: otherUserId } = await seedUser({ emailVerified: true });
    const orgId = await seedOrg('Org compartida');
    await addMember(orgId, userId);
    await addMember(orgId, otherUserId);
    const alias = `sitio-compartido-${randomUUID()}`;
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: `acc-${alias}`,
        containerId: `c-${alias}`,
        credentialsRef: 'default',
        organizationId: orgId,
      });
    await db
      .insert(propertyAccess)
      .values({
        id: `pa-${randomUUID()}`,
        propertyAlias: alias,
        organizationId: orgId,
        userId,
        role: 'editor',
        createdAt: new Date(),
      });
    await db
      .insert(propertyAccess)
      .values({
        id: `pa-otro-${randomUUID()}`,
        propertyAlias: alias,
        organizationId: orgId,
        userId: otherUserId,
        role: 'admin',
        createdAt: new Date(),
      });

    await deleteUnverifiedUser(userId);

    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);
    expect((await db.select().from(member).where(eq(member.organizationId, orgId))).length).toBe(1);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.userId, userId))).length).toBe(0);
    expect((await db.select().from(propertyAccess).where(eq(propertyAccess.userId, otherUserId))).length).toBe(1);
  });

  // Timeout explícito más largo que el default (5000ms) — mismo motivo que
  // el test análogo en tests/gtm.google-account-replacement.test.ts: seed
  // real a varias tablas + Better Auth real (no mockeado, solo
  // getAccessToken lo está) + llamada mockeada a GTM. Bajo la suite
  // completa corriendo en paralelo esto superaba los 5000ms sin ser un hang
  // (gap real encontrado, no "flakiness" sin explicación).
  it('con una cuenta de Google vinculada y propiedades dependientes: revoca en GTM, las desconecta, y RECIÉN AHÍ borra sin chocar contra la foreign key', async () => {
    const { id: userId } = await seedUser();
    const orgId = await seedOrg('Org google');
    const googleAccountId = `acc-google-${randomUUID()}`;
    await db
      .insert(account)
      .values({
        id: googleAccountId,
        accountId: 'google-sub-1',
        providerId: 'google',
        userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const alias = `sitio-google-${randomUUID()}`;
    await db.insert(gtmProperties).values({
      alias,
      accountId: 'gtm-acc-1',
      containerId: 'c1',
      credentialsRef: 'default',
      organizationId: orgId,
      grantedViaAccountId: googleAccountId,
    });
    userPermissionsList.mockClear();

    await deleteUnverifiedUser(userId);

    expect(userPermissionsList).toHaveBeenCalled();
    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).not.toBeNull();
    expect(propertyRow!.grantedViaAccountId).toBeNull();
    expect((await db.select().from(account).where(eq(account.id, googleAccountId))).length).toBe(0);
    expect((await db.select().from(user).where(eq(user.id, userId))).length).toBe(0);
  }, 20000);

  it('con una cuenta gtm-org-admin (conexión de Google por-organización): revoca y desconecta esa organización también, no solo el camino de login', async () => {
    const { id: userId } = await seedUser();
    const orgId = await seedOrg('Org con conexión dedicada');
    await addMember(orgId, userId);
    const orgAdminAccountId = `acc-org-admin-${randomUUID()}`;
    await db.insert(account).values({
      id: orgAdminAccountId,
      accountId: 'sub-org-admin-1',
      providerId: 'gtm-org-admin',
      userId,
      scope: 'https://www.googleapis.com/auth/tagmanager.manage.users',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(organizationGoogleConnections).values({
      organizationId: orgId,
      accountId: orgAdminAccountId,
      googleAccountId: 'sub-org-admin-1',
      connectedByUserId: userId,
      connectedAt: new Date(),
    });
    const alias = `sitio-org-admin-${randomUUID()}`;
    await db
      .insert(gtmProperties)
      .values({
        alias,
        accountId: `gtm-acc-${alias}`,
        containerId: `cont-${alias}`,
        credentialsRef: 'default',
        organizationId: orgId,
      });
    userPermissionsList.mockClear();

    await deleteUnverifiedUser(userId);

    expect(userPermissionsList).toHaveBeenCalled();
    const [propertyRow] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(propertyRow!.disconnectedAt).not.toBeNull();
    expect((await db.select().from(account).where(eq(account.id, orgAdminAccountId))).length).toBe(0);
  }, 20000);
});

describe('deleteExpiredUnverifiedAccounts', () => {
  it('borra solo las cuentas sin confirmar hace MÁS de 7 días, nunca las recientes ni las ya verificadas', async () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const days = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000);

    const expired = await seedUser({ createdAt: days(UNVERIFIED_ACCOUNT_RETENTION_DAYS + 1) });
    const recent = await seedUser({ createdAt: days(1) });
    const verifiedOld = await seedUser({ emailVerified: true, createdAt: days(30) });

    const deletedEmails = await deleteExpiredUnverifiedAccounts(now);

    expect(deletedEmails).toEqual([expired.email]);
    expect((await db.select().from(user).where(eq(user.id, expired.id))).length).toBe(0);
    expect((await db.select().from(user).where(eq(user.id, recent.id))).length).toBe(1);
    expect((await db.select().from(user).where(eq(user.id, verifiedOld.id))).length).toBe(1);
  });
});
