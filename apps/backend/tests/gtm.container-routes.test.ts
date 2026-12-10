/**
 * POST /api/gtm-containers (src/gtm/container-routes.ts) — la única forma de
 * crear un contenedor GTM nuevo en este sistema. A diferencia de las rutas
 * de propiedades (ver server.test.ts), esta no tiene propertyAlias así que
 * el rol que importa es el de ORGANIZACIÓN (tabla `member` de Better Auth,
 * `owner`/`admin`), no el rol por propiedad — ver ARCHITECTURE.md 12.1.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return {
    ...actual,
    getGtmClient: vi.fn(() => ({
      createContainer: vi.fn(async (accountId: string, name: string) => ({
        containerId: `cont-${name}`,
        publicId: `GTM-${accountId}`,
      })),
    })),
  };
});

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { getGtmClient } from '../src/gtm/client.js';

const SESSION_EMAIL = 'test-container-routes@ejemplo.com';
const ORG_ID = 'org-container-routes-test';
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
    .values({ id: ORG_ID, name: 'Org container routes', slug: ORG_ID, createdAt: new Date() });
  // La sesión de test necesita elegir esta organización como activa — mismo
  // efecto que authClient.organization.setActive() del lado del cliente,
  // que requireOrgAdmin() (src/lib/authorize.ts) exige antes de mirar el rol.
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
});

describe('POST /api/gtm-containers', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-containers',
      payload: { accountId: 'acc-1', name: 'Nuevo', usageContext: ['web'] },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza a un miembro sin rol owner/admin en la organización activa', async () => {
    await db
      .insert(member)
      .values({
        id: 'member-plain',
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'member',
        createdAt: new Date(),
      });
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-containers',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { accountId: 'acc-1', name: 'Nuevo', usageContext: ['web'] },
    });
    expect(response.statusCode).toBe(401);
    await db.delete(member).where(eq(member.id, 'member-plain'));
  });

  it('crea el contenedor cuando el rol de organización es admin, y devuelve containerId/publicId', async () => {
    await db
      .insert(member)
      .values({
        id: 'member-admin',
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'admin',
        createdAt: new Date(),
      });
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-containers',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { accountId: 'acc-1', name: 'Nuevo', usageContext: ['web'] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ containerId: 'cont-Nuevo', publicId: 'GTM-acc-1' });
    expect(getGtmClient).toHaveBeenCalled();
  });

  it('rechaza un usageContext vacío con VALIDATION_ERROR', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-containers',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { accountId: 'acc-1', name: 'Nuevo', usageContext: [] },
    });
    expect(response.statusCode).toBe(400);
  });
});
