/**
 * El SDK de tracking va solo en el contenedor constructor de cada par
 * (`customHtmlProperty`) y nunca en el receptor (`listenerProperty`) —
 * decisión del usuario, 2026-12-05 (gtm/tracking-sdk-hub.ts). Cubre la
 * entrada compartida `installAndPublishTrackingSdk` (vía la ruta "Verificar
 * SDK"), el estado de solo lectura, la tool del chat y el aviso al guardar la
 * política.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

vi.mock('../src/config/app.js', () => ({
  TRACKING_SDK_URL: 'https://sdk.example.com/v1/tracking-sdk.js',
  APP_NAME: 'GTM Tracking Agent',
}));

let mockTagAlreadyLive = false;

const fakeClient = {
  getOrCreateDefaultWorkspace: vi.fn(async () => 'ws-default'),
  listWorkspaces: vi.fn(async () => [{ workspaceId: 'ws-default', name: 'Default Workspace' }]),
  createWorkspace: vi.fn(async () => 'ws-sdk-aislado'),
  listTags: vi.fn(async () => []),
  listTriggers: vi.fn(async () => [{ triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' }]),
  createTag: vi.fn(async () => ({ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' })),
  updateTag: vi.fn(async () => ({ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' })),
  deleteTag: vi.fn(async () => undefined),
  createTrigger: vi.fn(async () => ({ triggerId: 'trg-init-new', name: 'Initialization - All Pages', type: 'INIT' })),
  listFolders: vi.fn(async () => [{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
  createFolder: vi.fn(async () => ({ folderId: 'folder-1', name: 'GTM Tracking Agent' })),
  moveEntityToFolder: vi.fn(async () => undefined),
  getLiveVersion: vi.fn(async () => ({ tag: mockTagAlreadyLive ? [{ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' }] : [] })),
};

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(() => fakeClient) };
});

vi.mock('../src/approval/diff.js', () => ({
  computeWorkspaceDiff: vi.fn(async () => ({
    live: { tags: [], triggers: [], variables: [] },
    workspace: {
      tags: [{ entityType: 'tag', entityId: 'tag-sdk', name: '[Agent] SDK de Tracking', raw: { tagId: 'tag-sdk' } }],
      triggers: [{ entityType: 'trigger', entityId: 'trg-init', name: 'Initialization - All Pages', raw: { triggerId: 'trg-init', type: 'INIT' } }],
      variables: [],
    },
    delta: null,
    customHtmlDiffs: [],
    pauseReasons: {},
  })),
}));
vi.mock('../src/mcp/tools/gtm.tools.js', () => ({
  gtm_create_version: vi.fn(async () => ({ containerVersionId: 'v-sdk-install' })),
  gtm_publish_version: vi.fn(async () => ({ published: true })),
}));

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, propertyAccess, member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { gtm_create_version, gtm_publish_version } from '../src/mcp/tools/gtm.tools.js';
import { gtm_ensure_tracking_sdk_installed } from '../src/mcp/tools/gtm-templates.tools.js';
import { setTagPlacementPolicy } from '../src/gtm/tag-placement-policy.js';
import { setContainerRole } from '../src/gtm/container-roles.js';

const SESSION_EMAIL = 'test-tracking-sdk-hub@ejemplo.com';
const ORG_ID = 'org-tracking-sdk-hub-test';
let AUTH_HEADERS: { cookie: string };
let SESSION_USER_ID: string;

async function loginAs(email: string): Promise<{ cookie: string }> {
  const app = buildServer();
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { 'content-type': 'application/json' },
    payload: { email, password: 'contraseña-de-test-123', name: 'Test', username: `user_${randomUUID().replace(/-/g, '').slice(0, 12)}` },
  });
  const setCookie = response.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return { cookie: cookieHeader!.split(';')[0]! };
}

async function insertProperty(alias: string, trackingSdkTagId: string | null = null): Promise<void> {
  await db.insert(gtmProperties).values({
    alias,
    accountId: `acc-${alias}`,
    containerId: `cont-${alias}`,
    credentialsRef: 'ref',
    activeWorkspaceId: 'ws-default',
    qaEnvironmentId: null,
    organizationId: ORG_ID,
    trackingSdkTagId,
  });
  await db.insert(propertyAccess).values({
    id: randomUUID(),
    propertyAlias: alias,
    organizationId: ORG_ID,
    userId: SESSION_USER_ID,
    role: 'approver',
    createdAt: new Date(),
  });
}

/** Crea un par constructor → receptor nuevo y lo deja como única política de la organización. */
async function createPair(hubSdkTagId: string | null = null): Promise<{ builder: string; hub: string }> {
  const suffix = Math.random().toString(36).slice(2);
  const builder = `sdk-hub-constructor-${suffix}`;
  const hub = `sdk-hub-receptor-${suffix}`;
  await insertProperty(builder);
  await insertProperty(hub, hubSdkTagId);
  await setTagPlacementPolicy(ORG_ID, { mode: 'split_by_type', pairs: [{ customHtmlProperty: builder, listenerProperty: hub }] });
  return { builder, hub };
}

function expectNoGtmWrites(): void {
  expect(fakeClient.listWorkspaces).not.toHaveBeenCalled();
  expect(fakeClient.createWorkspace).not.toHaveBeenCalled();
  expect(fakeClient.createTag).not.toHaveBeenCalled();
  expect(fakeClient.updateTag).not.toHaveBeenCalled();
  expect(fakeClient.deleteTag).not.toHaveBeenCalled();
  expect(fakeClient.createTrigger).not.toHaveBeenCalled();
  expect(gtm_create_version).not.toHaveBeenCalled();
  expect(gtm_publish_version).not.toHaveBeenCalled();
}

beforeAll(async () => {
  AUTH_HEADERS = await loginAs(SESSION_EMAIL);
  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;
  await db.insert(organization).values({ id: ORG_ID, name: 'Org sdk hub', slug: ORG_ID, createdAt: new Date() });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
  await db.insert(member).values({ id: 'member-sdk-hub', organizationId: ORG_ID, userId: SESSION_USER_ID, role: 'admin', createdAt: new Date() });
});

beforeEach(async () => {
  mockTagAlreadyLive = false;
  for (const fn of Object.values(fakeClient)) fn.mockClear();
  vi.mocked(gtm_create_version).mockClear();
  vi.mocked(gtm_publish_version).mockClear();
  await setTagPlacementPolicy(ORG_ID, { mode: 'independent' });
});

describe('SDK de tracking solo en el contenedor constructor', () => {
  it('receptor sin SDK: "Verificar SDK" devuelve not-needed-hub sin ninguna llamada a GTM', async () => {
    const { hub } = await createPair();
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${hub}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'not-needed-hub' });
    expect(fakeClient.getLiveVersion).not.toHaveBeenCalled();
    expectNoGtmWrites();
  });

  it('receptor sin SDK: el estado de solo lectura devuelve not-needed-hub', async () => {
    const { hub } = await createPair();
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${hub}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'not-needed-hub' });
    expect(fakeClient.getLiveVersion).not.toHaveBeenCalled();
  });

  it('receptor con el SDK ya publicado: estado e instalación devuelven installed-on-hub, sin borrar ni publicar nada', async () => {
    mockTagAlreadyLive = true;
    const { hub } = await createPair('tag-sdk');
    const app = buildServer();

    const status = await app.inject({ method: 'GET', url: `/api/properties/${hub}/sdk-install`, headers: AUTH_HEADERS });
    const install = await app.inject({ method: 'POST', url: `/api/properties/${hub}/sdk-install`, headers: AUTH_HEADERS });

    expect(status.json()).toEqual({ status: 'installed-on-hub', tagId: 'tag-sdk' });
    expect(install.json()).toEqual({ status: 'installed-on-hub', tagId: 'tag-sdk' });
    expectNoGtmWrites();
  });

  it('receptor con trackingSdkTagId guardado pero ya no publicado: not-needed-hub', async () => {
    const { hub } = await createPair('tag-sdk');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${hub}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'not-needed-hub' });
  });

  it('el constructor del par sigue instalando y publicando el SDK', async () => {
    const { builder } = await createPair();
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${builder}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(gtm_publish_version).toHaveBeenCalled();
  });

  it('una propiedad suelta sin rol confirmado no instala nada: role-not-confirmed, sin llamadas a GTM', async () => {
    const alias = `sdk-hub-suelta-${Math.random()}`;
    await insertProperty(alias);
    const app = buildServer();

    const install = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });
    const status = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(install.json()).toEqual({ status: 'role-not-confirmed' });
    expect(status.json()).toEqual({ status: 'role-not-confirmed' });
    expect(fakeClient.getLiveVersion).not.toHaveBeenCalled();
    expectNoGtmWrites();
  });

  it('una propiedad suelta con rol constructor confirmado sigue instalando y publicando el SDK', async () => {
    const alias = `sdk-hub-suelta-constructor-${Math.random()}`;
    await insertProperty(alias);
    await setContainerRole(alias, { roles: ['builder'], scope: { type: 'domain', host: `${alias}.com` } }, SESSION_EMAIL);
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
  });

  it('un contenedor marcado como no gestionado devuelve not-managed', async () => {
    const alias = `sdk-hub-no-gestionado-${Math.random()}`;
    await insertProperty(alias);
    await setContainerRole(alias, { roles: [] }, SESSION_EMAIL);
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'not-managed' });
    expectNoGtmWrites();
  });

  it('tool del chat: en el receptor responde not-needed-hub con un mensaje claro y no toca GTM', async () => {
    const { hub, builder } = await createPair();

    const hubResult = await gtm_ensure_tracking_sdk_installed(hub, 'ws-default');
    expect(hubResult).toMatchObject({ installed: false, reason: 'not-needed-hub' });
    expect((hubResult as { message: string }).message).toContain('no lleva el SDK');

    const loose = `sdk-hub-chat-suelta-${Math.random()}`;
    await insertProperty(loose);
    expect(await gtm_ensure_tracking_sdk_installed(loose, 'ws-default')).toMatchObject({ installed: false, reason: 'role-not-confirmed' });
    expect(fakeClient.listTags).not.toHaveBeenCalled();
    expectNoGtmWrites();

    const builderResult = await gtm_ensure_tracking_sdk_installed(builder, 'ws-default');
    expect(builderResult).toMatchObject({ installed: true, tagId: 'tag-sdk' });
  });

  it('guardar un par cuyo receptor ya tiene el SDK publicado avisa en la respuesta, sin bloquear', async () => {
    mockTagAlreadyLive = true;
    const suffix = Math.random().toString(36).slice(2);
    const builder = `sdk-hub-put-constructor-${suffix}`;
    const hub = `sdk-hub-put-receptor-${suffix}`;
    await insertProperty(builder);
    await insertProperty(hub, 'tag-sdk');
    const app = buildServer();

    const response = await app.inject({
      method: 'PUT',
      url: '/api/organizations/active/tag-placement-policy',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { mode: 'split_by_type', pairs: [{ customHtmlProperty: builder, listenerProperty: hub }] },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      mode: 'split_by_type',
      pairs: [{ customHtmlProperty: builder, listenerProperty: hub }],
      sdkOnHubAliases: [hub],
    });
    expectNoGtmWrites();
  });
});
