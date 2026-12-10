/**
 * src/auth/organization-deletion-routes.ts — mismo criterio de test que
 * gtm.property-lifecycle-routes.test.ts: sesión real vía sign-up, organización
 * activa seteada a mano en `session` (mismo efecto que
 * authClient.organization.setActive() del lado del cliente).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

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

async function makeMember(userId: string, organizationId: string, role: 'owner' | 'admin' | 'member'): Promise<void> {
  await db.update(session).set({ activeOrganizationId: organizationId }).where(eq(session.userId, userId));
  await db.insert(member).values({ id: `member-${randomUUID()}`, organizationId, userId, role, createdAt: new Date() });
}

async function seedOrg(name: string): Promise<string> {
  const id = `org-routes-${randomUUID()}`;
  await db.insert(organization).values({ id, name, slug: id, createdAt: new Date() });
  return id;
}

describe('GET /api/organizations/active-property-counts', () => {
  it('401 sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/organizations/active-property-counts' });
    expect(response.statusCode).toBe(401);
  });

  it('cuenta solo propiedades conectadas, y solo de las organizaciones del usuario', async () => {
    const orgWithActive = await seedOrg('Org con activas');
    const orgWithOnlyDisconnected = await seedOrg('Org solo desconectadas');
    const orgAjena = await seedOrg('Org ajena');
    const { cookie, userId } = await loginAs(`org-property-counts-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgWithActive, 'owner');
    await makeMember(userId, orgWithOnlyDisconnected, 'owner');
    // Nunca es member de orgAjena — no debe aparecer en el resultado.

    await db.insert(gtmProperties).values([
      {
        alias: `prop-activa-1-${randomUUID()}`,
        accountId: `acc-${randomUUID()}`,
        containerId: `c-${randomUUID()}`,
        credentialsRef: 'default',
        organizationId: orgWithActive,
      },
      {
        alias: `prop-activa-2-${randomUUID()}`,
        accountId: `acc-${randomUUID()}`,
        containerId: `c-${randomUUID()}`,
        credentialsRef: 'default',
        organizationId: orgWithActive,
      },
      {
        alias: `prop-desconectada-${randomUUID()}`,
        accountId: `acc-${randomUUID()}`,
        containerId: `c-${randomUUID()}`,
        credentialsRef: 'default',
        organizationId: orgWithOnlyDisconnected,
        disconnectedAt: new Date(),
      },
      {
        alias: `prop-ajena-${randomUUID()}`,
        accountId: `acc-${randomUUID()}`,
        containerId: `c-${randomUUID()}`,
        credentialsRef: 'default',
        organizationId: orgAjena,
      },
    ]);

    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active-property-counts',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body[orgWithActive]).toBe(2);
    expect(body[orgWithOnlyDisconnected]).toBeUndefined();
    expect(body[orgAjena]).toBeUndefined();
  });
});

describe('GET /api/organizations/:organizationId/deletion-status', () => {
  it('401 sin sesión', async () => {
    const orgId = await seedOrg('Org GET status sin sesión');
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: `/api/organizations/${orgId}/deletion-status` });
    expect(response.statusCode).toBe(401);
  });

  it('200 para cualquier rol (viewer del dato, no solo owner/admin)', async () => {
    const orgId = await seedOrg('Org GET status');
    const { cookie, userId } = await loginAs(`org-deletion-routes-member-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'member');

    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/organizations/${orgId}/deletion-status`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ pendingDeletion: false, propertyCount: 0 });
  });

  it('401 si el usuario no es miembro de esa organización', async () => {
    const orgId = await seedOrg('Org GET status ajena');
    const { cookie } = await loginAs(`org-deletion-routes-noone-${randomUUID()}@ejemplo.com`);

    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/organizations/${orgId}/deletion-status`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });
});

describe('POST /api/organizations/:organizationId/deletion-request', () => {
  it('401 sin sesión', async () => {
    const orgId = await seedOrg('Org POST sin sesión');
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: `/api/organizations/${orgId}/deletion-request` });
    expect(response.statusCode).toBe(401);
  });

  it('401 para un member', async () => {
    const orgId = await seedOrg('Org POST member');
    const { cookie, userId } = await loginAs(`org-deletion-routes-member2-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'member');

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('401 para un admin — eliminar es exclusivo de owner', async () => {
    const orgId = await seedOrg('Org POST admin');
    const { cookie, userId } = await loginAs(`org-deletion-routes-admin-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'admin');

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('owner de una organización vacía: la borra al instante', async () => {
    const orgId = await seedOrg('Org POST owner vacía');
    const { cookie, userId } = await loginAs(`org-deletion-routes-owner-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'owner');

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ deleted: true });
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(0);
  });

  it('owner de una organización con propiedades: programa la eliminación, no borra nada todavía', async () => {
    const orgId = await seedOrg('Org POST owner con datos');
    const { cookie, userId } = await loginAs(`org-deletion-routes-owner2-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'owner');
    await db
      .insert(gtmProperties)
      .values({
        alias: `prop-routes-${randomUUID()}`,
        accountId: 'acc-1',
        containerId: 'c1',
        credentialsRef: 'default',
        organizationId: orgId,
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ deleted: false });
    expect((await db.select().from(organization).where(eq(organization.id, orgId))).length).toBe(1);

    const statusResponse = await app.inject({
      method: 'GET',
      url: `/api/organizations/${orgId}/deletion-status`,
      headers: { cookie },
    });
    expect(statusResponse.json()).toMatchObject({ pendingDeletion: true, propertyCount: 1 });
  });

  it('funciona sobre una organización que NO es la activa de la sesión (pedido explícito)', async () => {
    const otherOrgId = await seedOrg('Org activa (otra)');
    const targetOrgId = await seedOrg('Org POST owner no activa');
    const { cookie, userId } = await loginAs(`org-deletion-routes-owner-inactive-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, otherOrgId, 'owner'); // makeMember() deja otherOrgId como activa de la sesión
    await db
      .insert(member)
      .values({
        id: `member-${randomUUID()}`,
        organizationId: targetOrgId,
        userId,
        role: 'owner',
        createdAt: new Date(),
      });

    const [sessionRow] = await db.select().from(session).where(eq(session.userId, userId));
    expect(sessionRow!.activeOrganizationId).toBe(otherOrgId);

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/organizations/${targetOrgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ deleted: true });
    expect((await db.select().from(organization).where(eq(organization.id, targetOrgId))).length).toBe(0);
    expect((await db.select().from(organization).where(eq(organization.id, otherOrgId))).length).toBe(1);
  });
});

describe('DELETE /api/organizations/:organizationId/deletion-request', () => {
  it('401 para un admin', async () => {
    const orgId = await seedOrg('Org DELETE admin');
    const { cookie, userId } = await loginAs(`org-deletion-routes-admin2-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'admin');

    const app = buildServer();
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(401);
  });

  it('owner cancela un pedido en curso', async () => {
    const orgId = await seedOrg('Org DELETE owner');
    const { cookie, userId } = await loginAs(`org-deletion-routes-owner3-${randomUUID()}@ejemplo.com`);
    await makeMember(userId, orgId, 'owner');
    await db
      .insert(gtmProperties)
      .values({
        alias: `prop-cancelable-${randomUUID()}`,
        accountId: 'acc-1',
        containerId: 'c1',
        credentialsRef: 'default',
        organizationId: orgId,
      });

    const app = buildServer();
    await app.inject({ method: 'POST', url: `/api/organizations/${orgId}/deletion-request`, headers: { cookie } });
    const cancelResponse = await app.inject({
      method: 'DELETE',
      url: `/api/organizations/${orgId}/deletion-request`,
      headers: { cookie },
    });
    expect(cancelResponse.statusCode).toBe(200);
    expect(cancelResponse.json()).toEqual({ cancelled: true });

    const statusResponse = await app.inject({
      method: 'GET',
      url: `/api/organizations/${orgId}/deletion-status`,
      headers: { cookie },
    });
    expect(statusResponse.json()).toMatchObject({ pendingDeletion: false });
  });
});
