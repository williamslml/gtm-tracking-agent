/**
 * Prueba end-to-end (contra Better Auth real, no solo las funciones de
 * src/auth/property-access-cleanup.ts en aislamiento) de los dos hooks de
 * src/auth/auth.ts. Encontrado en la auditoría del plan de multitenancy:
 * `afterDeleteOrganization` NUNCA llega a correr si `property_access`/
 * `gtm_properties` todavía apuntan a la organización — el propio
 * `adapter.deleteOrganization()` de Better Auth revienta primero contra la
 * foreign key (better-sqlite3 corre con foreign_keys=ON). Por eso el hook
 * real es `beforeDeleteOrganization` — este test corre contra el endpoint
 * real (`POST /api/auth/organization/delete`), no mockea nada, así que
 * hubiera fallado con el hook mal elegido.
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, propertyAccess, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';
import { buildServer } from '../src/server.js';

vi.mock('../src/notifications/resend-gateway.js', () => ({
  getEmailGateway: () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }),
}));

async function loginAndGetCookie(app: ReturnType<typeof buildServer>, email: string): Promise<string> {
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

describe('borrar una organización (Better Auth real) con propiedades asignadas', () => {
  it('no revienta contra la foreign key — property_access se borra y gtm_properties queda con organization_id null', async () => {
    const app = buildServer();
    const cookie = await loginAndGetCookie(app, `org-lifecycle-${Math.random()}@ejemplo.com`);

    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { name: 'Org a borrar', slug: `org-a-borrar-${Math.random()}` },
    });
    expect(createResponse.statusCode).toBe(200);
    const org = createResponse.json();

    const alias = `org-lifecycle-prop-${Math.random()}`;
    await db.insert(gtmProperties).values({
      alias,
      accountId: 'acc',
      containerId: 'cont',
      credentialsRef: 'ref',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: org.id,
    });
    await grantPropertyAccess(alias, org.id, org.members[0].userId, 'admin');

    const deleteResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/delete',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { organizationId: org.id },
    });

    expect(deleteResponse.statusCode).toBe(200);

    const remainingAccess = await db.select().from(propertyAccess).where(eq(propertyAccess.organizationId, org.id));
    expect(remainingAccess).toHaveLength(0);

    const [property] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(property!.organizationId).toBeNull();
    // Timeout explícito: crea la organización con Better Auth real + la
    // propiedad + borra, todo contra SQLite — con la suite completa corriendo
    // en paralelo supera el default de 5s y falla por tiempo, no por lógica.
  }, 30_000);
});

describe('crear una organización (Better Auth real) siembra Knowledge automáticamente', () => {
  it('afterCreateOrganization deja la organización con las 55 filas de eventos y 32 de parámetros del seed por defecto', async () => {
    const app = buildServer();
    const cookie = await loginAndGetCookie(app, `org-knowledge-seed-${Math.random()}@ejemplo.com`);

    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { name: 'Org con Knowledge', slug: `org-con-knowledge-${Math.random()}` },
    });
    expect(createResponse.statusCode).toBe(200);
    const org = createResponse.json();

    const setActiveResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/set-active',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { organizationId: org.id },
    });
    expect(setActiveResponse.statusCode).toBe(200);

    const knowledgeResponse = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/knowledge',
      headers: { cookie },
    });
    expect(knowledgeResponse.statusCode).toBe(200);
    const knowledge = knowledgeResponse.json();
    expect(knowledge.events).toHaveLength(55);
    expect(knowledge.parameters).toHaveLength(32);
    expect(knowledge.events.some((e: { name: string }) => e.name === 'purchase')).toBe(true);
  });
});

describe('salir de una organización (Better Auth real)', () => {
  it('quien se va pierde sus roles por propiedad en esa organización', async () => {
    const app = buildServer();
    const ownerCookie = await loginAndGetCookie(app, `org-leave-owner-${Math.random()}@ejemplo.com`);
    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie: ownerCookie, 'content-type': 'application/json' },
      payload: { name: 'Org con salida', slug: `org-salida-${Math.random()}` },
    });
    const org = createResponse.json();

    const memberEmail = `org-leave-member-${Math.random()}@ejemplo.com`;
    const memberCookie = await loginAndGetCookie(app, memberEmail);
    const [memberUser] = await db.select().from(user).where(eq(user.email, memberEmail));
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: org.id, userId: memberUser!.id, role: 'member', createdAt: new Date() });
    const alias = `org-leave-prop-${Math.random()}`;
    await db.insert(gtmProperties).values({ alias, accountId: 'acc', containerId: `c-${alias}`, credentialsRef: 'ref', organizationId: org.id });
    await grantPropertyAccess(alias, org.id, memberUser!.id, 'approver');

    const leaveResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/leave',
      headers: { cookie: memberCookie, 'content-type': 'application/json' },
      payload: { organizationId: org.id },
    });

    expect(leaveResponse.statusCode).toBe(200);
    expect(await db.select().from(propertyAccess).where(eq(propertyAccess.userId, memberUser!.id))).toHaveLength(0);
  }, 30_000);
});
