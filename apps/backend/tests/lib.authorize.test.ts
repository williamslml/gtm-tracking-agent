/**
 * Ver src/lib/authorize.ts (M3, enforcement) — los 4 niveles de rol de
 * property_access, el caso sin ningún rol, y requireSelf (rutas per-usuario).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, session, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';
import { authorize, requireSelf } from '../src/lib/authorize.js';
import { buildServer } from '../src/server.js';

const ORG_ID = 'org-authorize-test';

async function loginAndGetCookie(email: string): Promise<string> {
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
  return cookieHeader!.split(';')[0]!;
}

function fakeRequest(cookie: string): FastifyRequest {
  return { headers: { cookie } } as unknown as FastifyRequest;
}

let viewerUserId: string;
let viewerCookie: string;

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: 'authz-prop',
    accountId: 'acc1',
    containerId: 'cont1',
    credentialsRef: 'ref',
    activeWorkspaceId: null,
    qaEnvironmentId: null,
    organizationId: ORG_ID,
  });

  viewerCookie = await loginAndGetCookie('authz-viewer@ejemplo.com');
  const [viewer] = await db.select().from(user).where(eq(user.email, 'authz-viewer@ejemplo.com'));
  viewerUserId = viewer!.id;
  // grantPropertyAccess() exige que el sujeto sea miembro de la organización
  // dueña de la propiedad (gap de IDOR cerrado en auditoría).
  await db
    .insert(member)
    .values({
      id: `member-${viewerUserId}`,
      organizationId: ORG_ID,
      userId: viewerUserId,
      role: 'member',
      createdAt: new Date(),
    });
  await grantPropertyAccess('authz-prop', ORG_ID, viewerUserId, 'viewer');
  // authorize() ahora exige organización ACTIVA que coincida (gap real
  // cerrado en esta auditoría, ver property-access.ts) — sin esto, el resto
  // de los tests de este describe fallarían por falta de organización
  // activa, no por lo que realmente están probando.
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, viewerUserId));
});

describe('authorize', () => {
  it('deja pasar cuando el rol alcanza exactamente el mínimo pedido', async () => {
    await expect(authorize(fakeRequest(viewerCookie), 'authz-prop', 'viewer')).resolves.toMatchObject({
      userId: viewerUserId,
    });
  });

  it('rechaza cuando el rol es insuficiente (viewer pidiendo editor+)', async () => {
    await expect(authorize(fakeRequest(viewerCookie), 'authz-prop', 'editor')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('rechaza cuando el usuario no tiene ningún rol en la propiedad', async () => {
    const otherCookie = await loginAndGetCookie('authz-sin-acceso@ejemplo.com');
    await expect(authorize(fakeRequest(otherCookie), 'authz-prop', 'viewer')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('gap real cerrado en auditoría: un property_access legítimo de la propiedad, pero con OTRA organización activa, se rechaza igual que "sin rol" — publicar/aprobar/etc. no puede depender de un rol de otra organización', async () => {
    const email = 'authz-otra-org-activa@ejemplo.com';
    const cookie = await loginAndGetCookie(email);
    const [otherOrgUser] = await db.select().from(user).where(eq(user.email, email));
    const userId = otherOrgUser!.id;
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: ORG_ID, userId, role: 'member', createdAt: new Date() });
    // Rol legítimo de verdad sobre 'authz-prop' (organización dueña: ORG_ID) — el punto del test es que esto NO alcanza si la organización ACTIVA de la sesión es otra.
    await grantPropertyAccess('authz-prop', ORG_ID, userId, 'admin');

    const otherOrgId = 'org-authorize-test-otra';
    await db.insert(organization).values({ id: otherOrgId, name: 'Otra org', slug: otherOrgId, createdAt: new Date() });
    await db
      .insert(member)
      .values({
        id: `member-${userId}-otra`,
        organizationId: otherOrgId,
        userId,
        role: 'member',
        createdAt: new Date(),
      });
    await db.update(session).set({ activeOrganizationId: otherOrgId }).where(eq(session.userId, userId));

    await expect(authorize(fakeRequest(cookie), 'authz-prop', 'viewer')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('los 4 niveles de rol ordenan correctamente (viewer < editor < approver < admin)', async () => {
    const cookie = await loginAndGetCookie('authz-escalera@ejemplo.com');
    const [escalera] = await db.select().from(user).where(eq(user.email, 'authz-escalera@ejemplo.com'));
    const userId = escalera!.id;
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: ORG_ID, userId, role: 'member', createdAt: new Date() });
    await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, userId));

    for (const role of ['viewer', 'editor', 'approver', 'admin'] as const) {
      await grantPropertyAccess('authz-prop', ORG_ID, userId, role);
      // Un rol X pasa authorize() para minRole X y para todo lo menor, nunca para lo mayor.
      const ranks = ['viewer', 'editor', 'approver', 'admin'] as const;
      const roleIndex = ranks.indexOf(role);
      for (const [i, minRole] of ranks.entries()) {
        const request = fakeRequest(cookie);
        if (i <= roleIndex) {
          await expect(authorize(request, 'authz-prop', minRole)).resolves.toBeTruthy();
        } else {
          await expect(authorize(request, 'authz-prop', minRole)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
        }
      }
    }
  });
});

describe('requireSelf', () => {
  it('deja pasar cuando el :userId de la URL es el de la sesión', async () => {
    await expect(requireSelf(fakeRequest(viewerCookie), viewerUserId)).resolves.toMatchObject({ userId: viewerUserId });
  });

  it('rechaza cuando el :userId de la URL es el de otro usuario', async () => {
    await expect(requireSelf(fakeRequest(viewerCookie), 'algún-otro-id')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});
