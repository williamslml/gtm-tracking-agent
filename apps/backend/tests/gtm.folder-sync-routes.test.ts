/**
 * POST /api/properties/:propertyAlias/folder-sync[/adopt]
 * (src/gtm/folder-sync-routes.ts, PLAN carpeta GTM Tracking Agent + Sincronizar, Cambio 2)
 * — solo UI de Catálogo, sin tool de chat. Rol mínimo `editor` (mismo nivel
 * que la única escritura hoy en Catálogo, PUT .../catalog/:id/parameters/:name).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';

vi.mock('../src/gtm/folder-sync.js', () => ({
  findUnmanagedAgentEntities: vi.fn(async () => [{ entityType: 'tag', entityId: 'tag-nuevo', name: 'Creado a mano' }]),
  cleanupDeletedManagedEntities: vi.fn(async () => 2),
}));
vi.mock('../src/mcp/tools/gtm.tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/mcp/tools/gtm.tools.js')>();
  return { ...actual, gtm_adopt_entity: vi.fn(async () => undefined) };
});

import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, session, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';
import { buildServer } from '../src/server.js';
import { gtm_adopt_entity } from '../src/mcp/tools/gtm.tools.js';

const ORG_ID = 'org-folder-sync-routes-test';
const PROP = 'folder-sync-routes-prop';
let editorCookie: string;
let editorUserId: string;
let viewerCookie: string;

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
  const [u] = await db.select().from(user).where(eq(user.email, email));
  return { cookie: cookieHeader!.split(';')[0]!, userId: u!.id };
}

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org folder sync', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: PROP,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws1',
    qaEnvironmentId: null,
    organizationId: ORG_ID,
  });

  const editor = await loginAs('folder-sync-editor@ejemplo.com');
  editorCookie = editor.cookie;
  editorUserId = editor.userId;
  await db.insert(member).values({
    id: `member-${editorUserId}`,
    organizationId: ORG_ID,
    userId: editorUserId,
    role: 'member',
    createdAt: new Date(),
  });
  await grantPropertyAccess(PROP, ORG_ID, editorUserId, 'editor');
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, editorUserId));

  const viewer = await loginAs('folder-sync-viewer@ejemplo.com');
  viewerCookie = viewer.cookie;
  await db.insert(member).values({
    id: `member-${viewer.userId}`,
    organizationId: ORG_ID,
    userId: viewer.userId,
    role: 'member',
    createdAt: new Date(),
  });
  await grantPropertyAccess(PROP, ORG_ID, viewer.userId, 'viewer');
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, viewer.userId));
});

describe('POST /api/properties/:propertyAlias/folder-sync', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: `/api/properties/${PROP}/folder-sync` });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza con rol viewer (necesita editor+)', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/properties/${PROP}/folder-sync`,
      headers: { cookie: viewerCookie },
    });
    expect(response.statusCode).toBe(401);
  });

  it('con rol editor, limpia lo desactualizado y devuelve lo descubierto', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/properties/${PROP}/folder-sync`,
      headers: { cookie: editorCookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      removedCount: 2,
      discovered: [{ entityType: 'tag', entityId: 'tag-nuevo', name: 'Creado a mano' }],
    });
  });
});

describe('POST /api/properties/:propertyAlias/folder-sync/adopt', () => {
  it('rechaza con rol viewer', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/properties/${PROP}/folder-sync/adopt`,
      headers: { cookie: viewerCookie, 'content-type': 'application/json' },
      payload: { entityType: 'tag', entityId: 'tag-nuevo' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('con rol editor, adopta la entidad pedida', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/properties/${PROP}/folder-sync/adopt`,
      headers: { cookie: editorCookie, 'content-type': 'application/json' },
      payload: { entityType: 'tag', entityId: 'tag-nuevo' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ adopted: true });
    expect(gtm_adopt_entity).toHaveBeenCalledWith(PROP, 'ws1', 'tag', 'tag-nuevo');
  });
});
