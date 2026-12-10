/**
 * GET/PUT /api/organizations/active/tag-placement-policy
 * (src/gtm/tag-placement-routes.ts) — lectura para cualquier sesión con
 * organización activa (la necesita el chat), escritura solo owner/admin.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const SESSION_EMAIL = 'test-tag-placement-routes@ejemplo.com';
const ORG_ID = 'org-tag-placement-routes-test';
const PROP_A = 'tp-routes-prop-a';
const PROP_B = 'tp-routes-prop-b';
let AUTH_HEADERS: { cookie: string };
let SESSION_USER_ID: string;

async function loginAs(email: string): Promise<{ cookie: string }> {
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
  return { cookie: cookieHeader!.split(';')[0]! };
}

beforeAll(async () => {
  AUTH_HEADERS = await loginAs(SESSION_EMAIL);
  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;

  await db
    .insert(organization)
    .values({ id: ORG_ID, name: 'Org tag placement routes', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values([
    { alias: PROP_A, accountId: 'a', containerId: 'c1', credentialsRef: 'r', organizationId: ORG_ID },
    { alias: PROP_B, accountId: 'a', containerId: 'c2', credentialsRef: 'r', organizationId: ORG_ID },
  ]);
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
});

describe('GET /api/organizations/active/tag-placement-policy', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/organizations/active/tag-placement-policy' });
    expect(response.statusCode).toBe(401);
  });

  it('cualquier sesión con organización activa puede leerla (sin rol admin)', async () => {
    await db
      .insert(member)
      .values({
        id: 'member-tp-plain',
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'member',
        createdAt: new Date(),
      });
    const app = buildServer();

    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/tag-placement-policy',
      headers: AUTH_HEADERS,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ mode: 'independent', pairs: [] });
    await db.delete(member).where(eq(member.id, 'member-tp-plain'));
  });
});

describe('PUT /api/organizations/active/tag-placement-policy', () => {
  it('rechaza a un miembro sin rol owner/admin', async () => {
    await db
      .insert(member)
      .values({
        id: 'member-tp-plain-2',
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'member',
        createdAt: new Date(),
      });
    const app = buildServer();

    const response = await app.inject({
      method: 'PUT',
      url: '/api/organizations/active/tag-placement-policy',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { mode: 'split_by_type', pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }] },
    });

    expect(response.statusCode).toBe(401);
    await db.delete(member).where(eq(member.id, 'member-tp-plain-2'));
  });

  it('admin de organización puede setearla, y GET refleja el cambio', async () => {
    await db
      .insert(member)
      .values({
        id: 'member-tp-admin',
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'admin',
        createdAt: new Date(),
      });
    const app = buildServer();

    const putResponse = await app.inject({
      method: 'PUT',
      url: '/api/organizations/active/tag-placement-policy',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: {
        mode: 'split_by_type',
        pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
      },
    });
    expect(putResponse.statusCode).toBe(200);

    const getResponse = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/tag-placement-policy',
      headers: AUTH_HEADERS,
    });
    expect(getResponse.json()).toEqual({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: PROP_A, listenerProperty: PROP_B }],
    });
  });
});
