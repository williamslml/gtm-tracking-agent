/**
 * GET /api/organizations/my-roles (src/auth/organization-roles-routes.ts)
 * — un usuario puede pertenecer a varias organizaciones con roles
 * distintos en cada una; esto le da al frontend el rol de CADA una en un
 * solo request (ver ARCHITECTURE.md 13.4, `organization-switcher.tsx`).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { member, organization, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

async function signUpAndGetCookie(email: string): Promise<string> {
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

describe('GET /api/organizations/my-roles', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/organizations/my-roles' });
    expect(response.statusCode).toBe(401);
  });

  it('devuelve el rol del usuario en CADA una de sus organizaciones', async () => {
    const email = `roles-${Math.random()}@ejemplo.com`;
    const cookie = await signUpAndGetCookie(email);
    const app = buildServer();
    const [sessionUser] = await db.select().from(user).where(eq(user.email, email));
    const userId = sessionUser!.id;

    await db.insert(organization).values([
      { id: 'org-roles-a', name: 'Org A', slug: `org-roles-a-${Math.random()}`, createdAt: new Date() },
      { id: 'org-roles-b', name: 'Org B', slug: `org-roles-b-${Math.random()}`, createdAt: new Date() },
    ]);
    await db.insert(member).values([
      { id: randomUUID(), organizationId: 'org-roles-a', userId, role: 'owner', createdAt: new Date() },
      { id: randomUUID(), organizationId: 'org-roles-b', userId, role: 'member', createdAt: new Date() },
    ]);

    const response = await app.inject({ method: 'GET', url: '/api/organizations/my-roles', headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(
      expect.arrayContaining([
        { organizationId: 'org-roles-a', role: 'owner' },
        { organizationId: 'org-roles-b', role: 'member' },
      ])
    );
  });
});
