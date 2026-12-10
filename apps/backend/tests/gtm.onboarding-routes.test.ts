/**
 * Wizard de onboarding self-service (src/gtm/onboarding-routes.ts) —
 * GET .../accounts, GET .../accounts/:id/containers, POST .../setup.
 * Mismo gate de organización que gtm-containers (requireOrgAdmin, ver
 * gtm.container-routes.test.ts) — acá además se verifica el ORDEN real de
 * las llamadas: otorgar permisos en GTM ANTES de registrar la propiedad,
 * y grantPropertyAccess en el mismo request para que el admin quede con
 * acceso inmediato.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

let mockTrackingSdkUrl: string | undefined = 'https://sdk.example.com/v1/tracking-sdk.js';

vi.mock('../src/config/app.js', () => ({
  get TRACKING_SDK_URL() {
    return mockTrackingSdkUrl;
  },
  APP_NAME: 'GTM Tracking Agent',
}));

const fakeClient = {
  listAccounts: vi.fn(async () => [{ accountId: 'acc-1', name: 'Cuenta 1' }]),
  listContainers: vi.fn(async () => [{ containerId: 'cont-1', name: 'Web', publicId: 'GTM-ABC' }]),
  grantContainerPermission: vi.fn(async () => undefined),
  // Instalación proactiva del SDK de tracking (ver ensureTrackingSdkInstalled)
  // — vive en su propio workspace aislado (getOrCreateSdkWorkspace), nunca
  // en "Default Workspace" (pedido explícito, 2026-09-14).
  getOrCreateDefaultWorkspace: vi.fn(async () => 'ws-default'),
  listWorkspaces: vi.fn(async () => [{ workspaceId: 'ws-default', name: 'Default Workspace' }]),
  createWorkspace: vi.fn(async () => 'ws-sdk-aislado'),
  listTags: vi.fn(async () => []),
  listTriggers: vi.fn(async () => [{ triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' }]),
  createTag: vi.fn(async () => ({ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' })),
  listFolders: vi.fn(async () => [{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
  createFolder: vi.fn(async () => ({ folderId: 'folder-1', name: 'GTM Tracking Agent' })),
  moveEntityToFolder: vi.fn(async () => undefined),
  // Publicación automática del tag del SDK (ver isWorkspaceCleanExceptSdkInstall).
  getWorkspaceStatus: vi.fn(async () => ({ mergeConflict: [] })),
  createVersion: vi.fn(async () => ({ containerVersion: { containerVersionId: 'v-sdk-install' } })),
};

const fakePublishClient = {
  publishVersion: vi.fn(async () => ({ compilerError: false })),
};

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return {
    ...actual,
    getGtmClientForCredential: vi.fn(() => fakeClient),
    getPublishGtmClientForCredential: vi.fn(() => fakePublishClient),
    getAgentServiceAccountEmail: vi.fn(() => 'gtm-agent-editor@ejemplo.iam.gserviceaccount.com'),
    getPublishServiceAccountEmail: vi.fn(() => 'gtm-agent-publisher@ejemplo.iam.gserviceaccount.com'),
    registerProperty: vi.fn(async (input: { alias: string }) => ({
      alias: input.alias,
      accountId: 'acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: 'org-onboarding-test',
    })),
    // ensureTrackingSdkInstalled (instalación proactiva del SDK) resuelve la
    // propiedad de nuevo por su cuenta — registerProperty arriba no llega a
    // insertar nada real en gtm_properties (está mockeado), así que el
    // getProperty real de client.js no la encontraría.
    getProperty: vi.fn(async (alias: string) => ({
      alias,
      accountId: 'acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: 'org-onboarding-test',
    })),
  };
});
vi.mock('../src/gtm/organization-google-connection.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/organization-google-connection.js')>(
    '../src/gtm/organization-google-connection.js'
  );
  return {
    ...actual,
    resolveOrganizationGoogleCredential: vi.fn(async () => ({
      source: 'oauth' as const,
      accessToken: 'fake-token',
      accountId: 'acc-admin-google',
    })),
  };
});
vi.mock('../src/access/property-access.js', async () => {
  const actual = await vi.importActual<typeof import('../src/access/property-access.js')>(
    '../src/access/property-access.js'
  );
  return { ...actual, grantPropertyAccess: vi.fn(async () => undefined) };
});

// Publicación automática del tag del SDK — computeWorkspaceDiff mockeado
// (no depende de GTM real acá, se prueba su propia lógica por separado en
// diff.ts) para poder controlar el escenario "workspace limpio" vs. "el
// contenedor ya tenía otros cambios sin revisar". approval/store.js
// NO se mockea — createApprovalRecord/verifyAndConsumeApprovalRecord
// corren de verdad contra la DB de test, para probar el flujo real
// completo (registro creado → consumido → coincide).
let mockWorkspaceDiffHasExtraChanges = false;

function fakeTagEntity(entityId: string, name: string) {
  return { entityType: 'tag' as const, entityId, name, raw: { tagId: entityId, name } };
}
// Bug real corregido (2026-09-14): el trigger de inicialización que usa el
// tag del SDK tiene que aparecer en `workspace.triggers` (nunca en `live`,
// todavía sin publicar) — sin esto el mock no reproducía el escenario real
// que bloqueaba la auto-publicación (ver gtm/sdk-install-and-publish.ts).
function fakeTriggerEntity(entityId: string, name: string) {
  return { entityType: 'trigger' as const, entityId, name, raw: { triggerId: entityId, name, type: 'INIT' } };
}

vi.mock('../src/approval/diff.js', () => ({
  computeWorkspaceDiff: vi.fn(async () => ({
    live: { tags: [], triggers: [], variables: [] },
    workspace: {
      tags: mockWorkspaceDiffHasExtraChanges
        ? [fakeTagEntity('tag-sdk', '[Agent] SDK de Tracking'), fakeTagEntity('tag-otro', '[Agent] otro tag')]
        : [fakeTagEntity('tag-sdk', '[Agent] SDK de Tracking')],
      triggers: [fakeTriggerEntity('trg-init', 'Initialization - All Pages')],
      variables: [],
    },
    delta: null,
    customHtmlDiffs: [],
    pauseReasons: {},
  })),
}));
vi.mock('../src/gtm/credentials.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/credentials.js')>('../src/gtm/credentials.js');
  return { ...actual, resolvePublishCredential: vi.fn(async () => ({ source: 'service_account' as const })) };
});
// El SDK solo se instala en constructores confirmados (gtm/container-roles.ts). Estos
// tests prueban la instalación proactiva en sí, así que simulan un constructor
// confirmado; el caso sin rol confirmado tiene su propio test más abajo.
let mockRoleGate: 'install' | 'not-confirmed' = 'install';
vi.mock('../src/gtm/container-roles.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/gtm/container-roles.js')>()),
  getSdkRoleGate: vi.fn(async () => mockRoleGate),
}));
vi.mock('../src/catalog/reconcile.js', () => ({ reconcileAfterPublish: vi.fn(), reconcileAfterRollback: vi.fn() }));
vi.mock('../src/gtm/publish-history.js', () => ({ recordPublishHistory: vi.fn() }));
vi.mock('../src/notifications/service.js', () => ({ sendPublishedEmail: vi.fn(), sendRollbackEmail: vi.fn() }));

import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { approvalRecords, gtmProperties, member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { registerProperty, getGtmClientForCredential } from '../src/gtm/client.js';
import { grantPropertyAccess } from '../src/access/property-access.js';

const SESSION_EMAIL = 'test-onboarding-routes@ejemplo.com';
const ORG_ID = 'org-onboarding-test';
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

beforeEach(() => {
  mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
  mockRoleGate = 'install';
  mockWorkspaceDiffHasExtraChanges = false;
});

beforeAll(async () => {
  AUTH_HEADERS = await loginAs(SESSION_EMAIL);
  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;

  await db.insert(organization).values({ id: ORG_ID, name: 'Org onboarding', slug: ORG_ID, createdAt: new Date() });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
  await db
    .insert(member)
    .values({
      id: 'member-onboarding-admin',
      organizationId: ORG_ID,
      userId: SESSION_USER_ID,
      role: 'admin',
      createdAt: new Date(),
    });
});

describe('GET /api/gtm-onboarding/accounts', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/gtm-onboarding/accounts' });
    expect(response.statusCode).toBe(401);
  });

  it('admin de organización: devuelve las cuentas de listAccounts()', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/gtm-onboarding/accounts', headers: AUTH_HEADERS });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([{ accountId: 'acc-1', name: 'Cuenta 1' }]);
  });
});

describe('GET /api/gtm-onboarding/accounts/:accountId/containers', () => {
  it('devuelve los contenedores de listContainers()', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/gtm-onboarding/accounts/acc-1/containers',
      headers: AUTH_HEADERS,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([{ containerId: 'cont-1', name: 'Web', publicId: 'GTM-ABC' }]);
  });
});

describe('POST /api/gtm-onboarding/setup', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      payload: { alias: 'nueva', accountId: 'acc-1', containerId: 'cont-1' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza a un miembro sin rol owner/admin', async () => {
    const plainAuth = await loginAs('test-onboarding-plain-member@ejemplo.com');
    const [plainUser] = await db.select().from(user).where(eq(user.email, 'test-onboarding-plain-member@ejemplo.com'));
    await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, plainUser!.id));
    await db
      .insert(member)
      .values({
        id: 'member-onboarding-plain',
        organizationId: ORG_ID,
        userId: plainUser!.id,
        role: 'member',
        createdAt: new Date(),
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: plainAuth.cookie, 'content-type': 'application/json' },
      payload: { alias: 'nueva', accountId: 'acc-1', containerId: 'cont-1' },
    });
    expect(response.statusCode).toBe(401);
  });

  // Bug real corregido (2026-09-15, hallazgo del usuario contra "Sitio
  // de prueba"): la cuenta editora se otorgaba con nivel 'edit' de GTM, pero
  // `workspaces.create_version` la rechazaba igual (404 "Not found or
  // permission denied", sin importar el scope de OAuth) — solo funcionó con
  // nivel 'approve' (todavía por debajo de 'publish' en la jerarquía de GTM,
  // ver el comentario largo en `grantContainerPermission`, gtm/client.ts).
  it('otorga Approve a gtm-agent-editor y Publish a gtm-agent-publisher, registra la propiedad, y le da acceso admin al que configuró', async () => {
    fakeClient.grantContainerPermission.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'propiedad-nueva', accountId: 'acc-1', containerId: 'cont-1', baseUrl: 'https://propiedad-nueva.com' },
    });

    expect(response.statusCode).toBe(200);
    expect(fakeClient.grantContainerPermission).toHaveBeenNthCalledWith(
      1,
      'acc-1',
      'gtm-agent-editor@ejemplo.iam.gserviceaccount.com',
      'cont-1',
      'approve'
    );
    expect(fakeClient.grantContainerPermission).toHaveBeenNthCalledWith(
      2,
      'acc-1',
      'gtm-agent-publisher@ejemplo.iam.gserviceaccount.com',
      'cont-1',
      'publish'
    );
    expect(registerProperty).toHaveBeenCalledWith({
      alias: 'propiedad-nueva',
      accountId: 'acc-1',
      containerId: 'cont-1',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      grantedViaAccountId: 'acc-admin-google',
      containerPublicId: 'GTM-ABC',
      baseUrl: 'https://propiedad-nueva.com',
    });
    expect(grantPropertyAccess).toHaveBeenCalledWith('propiedad-nueva', ORG_ID, SESSION_USER_ID, 'admin');
  });

  it('sin rol de constructor confirmado, conectar la propiedad no instala el SDK', async () => {
    mockRoleGate = 'not-confirmed';
    fakeClient.createTag.mockClear();
    fakeClient.createWorkspace.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'propiedad-sin-rol', accountId: 'acc-1', containerId: 'cont-sin-rol', baseUrl: 'https://propiedad-sin-rol.com' },
    });

    expect(response.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fakeClient.createWorkspace).not.toHaveBeenCalled();
    expect(fakeClient.createTag).not.toHaveBeenCalled();
  });

  it('instala el tag del SDK de tracking automáticamente cuando TRACKING_SDK_URL está configurada', async () => {
    mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
    fakeClient.createTag.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'propiedad-con-sdk', accountId: 'acc-1', containerId: 'cont-1', baseUrl: 'https://propiedad-con-sdk.com' },
    });

    expect(response.statusCode).toBe(200);
    // Bug real corregido (2026-09-15): la instalación proactiva corre en
    // segundo plano (no bloquea el response, ver el comentario largo en
    // onboarding-routes.ts) — hay que esperarla, no asumir que ya terminó
    // apenas vuelve el response.
    await vi.waitFor(() =>
      expect(fakeClient.createTag).toHaveBeenCalledWith(
        expect.anything(),
        'ws-sdk-aislado',
        expect.objectContaining({ name: 'SDK de Tracking', firingTriggerId: ['trg-init'] })
      )
    );
    // Nunca en el workspace por defecto (pedido explícito, 2026-09-14).
    expect(fakeClient.getOrCreateDefaultWorkspace).not.toHaveBeenCalled();
  });

  // Bug real corregido (2026-09-15, hallazgo del usuario: "cuando conecto o
  // reconecto una propiedad no instala ningún SDK, ni siquiera evalúa si
  // existe o no"): la instalación proactiva usaba la credencial del ADMIN de
  // la organización (`resolveOrganizationGoogleCredential`, scope ÚNICO
  // `tagmanager.manage.users` — solo alcanza para otorgar permisos, nunca
  // para listar/crear workspaces o tags) en vez de la credencial del AGENTE
  // (`resolveAgentCredential`, AGENT_SCOPES). Este mock de
  // `getGtmClientForCredential` ignora qué credencial recibe (siempre
  // devuelve el mismo `fakeClient`), así que el test de arriba nunca
  // hubiera detectado el bug — acá se afirma explícitamente CON QUÉ
  // credencial se llama.
  it('la instalación proactiva del SDK usa la credencial del AGENTE, nunca la del admin de organización (esa solo tiene scope para otorgar permisos)', async () => {
    mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
    vi.mocked(getGtmClientForCredential).mockClear();
    const app = buildServer();

    await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'propiedad-credencial-sdk', accountId: 'acc-1', containerId: 'cont-1', baseUrl: 'https://propiedad-credencial-sdk.com' },
    });

    // Bug real corregido (2026-09-15): corre en segundo plano, hay que esperarla.
    await vi.waitFor(() => expect(getGtmClientForCredential).toHaveBeenCalledWith({ source: 'service_account' }));
  });

  it('no falla la conexión de la propiedad cuando TRACKING_SDK_URL todavía no está configurada', async () => {
    mockTrackingSdkUrl = undefined;
    fakeClient.createTag.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'propiedad-sin-sdk', accountId: 'acc-1', containerId: 'cont-1', baseUrl: 'https://propiedad-sin-sdk.com' },
    });

    expect(response.statusCode).toBe(200);
    expect(fakeClient.createTag).not.toHaveBeenCalled();
  });

  it('publica automáticamente el tag del SDK con un approval record real cuando el workspace queda limpio (solo ese tag)', async () => {
    mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
    mockWorkspaceDiffHasExtraChanges = false;
    fakeClient.createVersion.mockClear();
    fakePublishClient.publishVersion.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: {
        alias: 'propiedad-workspace-limpio',
        accountId: 'acc-1',
        containerId: 'cont-1',
        baseUrl: 'https://propiedad-workspace-limpio.com',
      },
    });

    expect(response.statusCode).toBe(200);
    // Bug real corregido (2026-09-15): corre en segundo plano, hay que
    // esperar a que termine antes de mirar sus efectos (incluida la DB).
    await vi.waitFor(() =>
      expect(fakeClient.createVersion).toHaveBeenCalledWith(
        expect.anything(),
        'ws-sdk-aislado',
        expect.stringContaining('sdk-install-')
      )
    );
    await vi.waitFor(() =>
      expect(fakePublishClient.publishVersion).toHaveBeenCalledWith(expect.anything(), 'v-sdk-install')
    );

    // La aprobación es real (approval/store.js no está mockeado): se creó
    // en la DB de test, vinculada a esta propiedad/versión, con el email de
    // la sesión real como aprobador (nunca un default ni algo del body), y
    // quedó consumida (usedAt no nulo) por gtm_publish_version.
    const [record] = await db
      .select()
      .from(approvalRecords)
      .where(
        and(
          eq(approvalRecords.containerVersionId, 'v-sdk-install'),
          eq(approvalRecords.propertyAlias, 'propiedad-workspace-limpio')
        )
      );
    expect(record).toMatchObject({
      propertyAlias: 'propiedad-workspace-limpio',
      action: 'publish',
      containerVersionId: 'v-sdk-install',
      approvedBy: SESSION_EMAIL,
    });
    expect(record?.usedAt).not.toBeNull();
  });

  it('NO publica automáticamente si el workspace tiene otros cambios sin revisar — deja el tag instalado nomás', async () => {
    mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
    mockWorkspaceDiffHasExtraChanges = true;
    fakeClient.createVersion.mockClear();
    fakePublishClient.publishVersion.mockClear();
    fakeClient.createTag.mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: {
        alias: 'propiedad-workspace-sucio',
        accountId: 'acc-1',
        containerId: 'cont-1',
        baseUrl: 'https://propiedad-workspace-sucio.com',
      },
    });

    expect(response.statusCode).toBe(200);
    // Bug real corregido (2026-09-15): corre en segundo plano — se espera a
    // que el tag se instale (confirma que el flujo avanzó) y se le da un
    // respiro extra antes de afirmar el negativo (que nunca llegue a
    // publicar), para no confundir "todavía no llegó a esa línea" con
    // "nunca la va a llamar".
    await vi.waitFor(() => expect(fakeClient.createTag).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    // ...pero nunca se crea/publica una versión, porque el diff no está limpio.
    expect(fakeClient.createVersion).not.toHaveBeenCalled();
    expect(fakePublishClient.publishVersion).not.toHaveBeenCalled();
  });

  it('rechaza body inválido (falta containerId) con VALIDATION_ERROR', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'nueva', accountId: 'acc-1' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('el dominio es obligatorio (pedido explícito) — rechaza sin baseUrl y sin una URL válida', async () => {
    const app = buildServer();
    const sinDominio = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'nueva', accountId: 'acc-1', containerId: 'cont-1' },
    });
    expect(sinDominio.statusCode).toBe(400);

    const dominioInvalido = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'nueva', accountId: 'acc-1', containerId: 'cont-1', baseUrl: 'no es una url' },
    });
    expect(dominioInvalido.statusCode).toBe(400);
  });

  it('bug real: reconectar con un alias DISTINTO al de una propiedad desconectada del mismo contenedor de GTM reactiva ESA propiedad (su alias original), no crea una nueva', async () => {
    await db.insert(gtmProperties).values({
      alias: 'vieja-desconectada',
      accountId: 'acc-reconexion',
      containerId: 'cont-reconexion',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      disconnectedAt: new Date('2026-01-01'),
    });
    vi.mocked(registerProperty).mockClear();
    vi.mocked(grantPropertyAccess).mockClear();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: {
        alias: 'nombre-distinto-que-tipeó-ahora',
        accountId: 'acc-reconexion',
        containerId: 'cont-reconexion',
        baseUrl: 'https://vieja-desconectada.com',
      },
    });

    expect(response.statusCode).toBe(200);
    expect(registerProperty).toHaveBeenCalledWith(expect.objectContaining({ alias: 'vieja-desconectada' }));
    expect(registerProperty).not.toHaveBeenCalledWith(
      expect.objectContaining({ alias: 'nombre-distinto-que-tipeó-ahora' })
    );
    expect(grantPropertyAccess).toHaveBeenCalledWith('vieja-desconectada', ORG_ID, SESSION_USER_ID, 'admin');
  });

  it('rechaza con VALIDATION_ERROR si ese contenedor de GTM ya está CONECTADO con otro alias — no deja duplicarlo', async () => {
    await db.insert(gtmProperties).values({
      alias: 'ya-conectada',
      accountId: 'acc-duplicado',
      containerId: 'cont-duplicado',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      disconnectedAt: null,
    });
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { alias: 'otro-nombre', accountId: 'acc-duplicado', containerId: 'cont-duplicado', baseUrl: 'https://otro-nombre.com' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain('ya está conectado como la propiedad "ya-conectada"');
  });

  it('bug real: "le di a agregar y me siguió saliendo la misma propiedad" — rechaza también cuando el alias tipeado coincide con el de la propiedad ya conectada, no lo deja pasar en silencio', async () => {
    await db.insert(gtmProperties).values({
      alias: 'ya-conectada-2',
      accountId: 'acc-duplicado-2',
      containerId: 'cont-duplicado-2',
      credentialsRef: 'default',
      organizationId: ORG_ID,
      disconnectedAt: null,
    });
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/gtm-onboarding/setup',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: {
        alias: 'ya-conectada-2',
        accountId: 'acc-duplicado-2',
        containerId: 'cont-duplicado-2',
        baseUrl: 'https://ya-conectada-2.com',
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toContain('ya está conectado como la propiedad "ya-conectada-2"');
  });
});
