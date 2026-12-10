/**
 * POST /api/properties/:propertyAlias/sdk-install ("Verificar SDK" del
 * popup de detalles, gtm/routes.ts) — a diferencia de la instalación
 * proactiva al conectar una propiedad (gtm.onboarding-routes.test.ts), acá
 * el error NUNCA se traga: mostrárselo al usuario es todo el punto de este
 * botón. Reusa `installAndPublishTrackingSdk` (gtm/sdk-install-and-publish.ts),
 * ya cubierta en detalle por gtm.tracking-sdk-install.test.ts — este archivo
 * prueba la ruta HTTP en sí: ACL, y que los 4 estados posibles lleguen
 * intactos hasta la respuesta.
 *
 * Pedido explícito del usuario (2026-09-14): "el SDK se autopublica apenas
 * se conecta la propiedad o en detalles de la propiedad" y el mensaje
 * `installed-not-published` "no debe existir" — por eso el SDK vive en su
 * propio workspace aislado (`getOrCreateSdkWorkspace`), nunca en el
 * workspace por defecto donde el chat acumula otros tags. El fixture de acá
 * mockea `listWorkspaces`/`createWorkspace` para ese workspace aislado; el
 * caso "otros cambios sin revisar" sigue existiendo como red de seguridad
 * (nunca se saltea el guard, ver SECURITY.md) pero ya no es el camino
 * esperado — nada más que el SDK debería tocar ese workspace nunca.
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
  getOrCreateDefaultWorkspace: vi.fn(async () => 'ws-default'),
  // Workspace aislado exclusivo del SDK (getOrCreateSdkWorkspace) — no
  // existe todavía por default, se crea la primera vez.
  listWorkspaces: vi.fn(async () => [{ workspaceId: 'ws-default', name: 'Default Workspace' }]),
  createWorkspace: vi.fn(async () => 'ws-sdk-aislado'),
  listTags: vi.fn(async () => []),
  listTriggers: vi.fn(async () => [{ triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' }]),
  createTag: vi.fn(async () => ({ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' })),
  updateTag: vi.fn(async () => ({ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' })),
  createTrigger: vi.fn(async () => ({ triggerId: 'trg-init-new', name: 'Initialization - All Pages', type: 'INIT' })),
  listFolders: vi.fn(async () => [{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
  createFolder: vi.fn(async () => ({ folderId: 'folder-1', name: 'GTM Tracking Agent' })),
  moveEntityToFolder: vi.fn(async () => undefined),
  // Bug real corregido (2026-09-14): GTM borra el workspace de origen al
  // crear una versión (`workspaces.create_version`, documentado en la
  // propia librería `googleapis`) — así que `getTrackingSdkStatus` ya NO
  // puede depender de que el workspace aislado siga existiendo, resuelve
  // "instalado" contra `getLiveVersion` directo (ver mockTagAlreadyLive).
  getLiveVersion: vi.fn(async () => ({ tag: mockTagAlreadyLive ? [{ tagId: 'tag-sdk', name: '[Agent] SDK de Tracking' }] : [] })),
};

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(() => fakeClient) };
});

let mockWorkspaceDiffHasExtraChanges = false;
// Bug real corregido (2026-09-14): cuando el trigger de inicialización YA
// estaba en el workspace pero sin publicar (ej. alguien lo creó a mano en
// GTM antes de instalar el SDK), tenía que seguir contando como "único
// cambio" para la auto-publicación — antes, no pasarlo al guard hacía que
// se viera como "otro cambio" y bloqueara todo. Por default el trigger ya
// está en el workspace (mismo shape que devolvería un `computeWorkspaceDiff`
// real), nunca en `live` (nunca se publicó todavía).
let mockTriggerAlreadyLive = false;
// Bug real corregido (2026-09-14): "el tag ya existe en el workspace" no es
// lo mismo que "el tag ya está publicado" — un tag creado en una corrida
// anterior que falló/quedó bloqueada ANTES de publicar seguía diciendo
// "already-installed" sin nunca intentar publicarlo. Por default el tag
// está en el workspace pero NO en `live` (recién creado, sin publicar).
let mockTagAlreadyLive = false;

function fakeTagEntity(entityId: string, name: string) {
  return { entityType: 'tag' as const, entityId, name, raw: { tagId: entityId, name } };
}
function fakeTriggerEntity(entityId: string, name: string) {
  return { entityType: 'trigger' as const, entityId, name, raw: { triggerId: entityId, name, type: 'INIT' } };
}

vi.mock('../src/approval/diff.js', () => ({
  computeWorkspaceDiff: vi.fn(async () => {
    const tagEntity = fakeTagEntity('tag-sdk', '[Agent] SDK de Tracking');
    const triggerEntity = fakeTriggerEntity('trg-init', 'Initialization - All Pages');
    return {
      live: {
        tags: mockTagAlreadyLive ? [tagEntity] : [],
        triggers: mockTriggerAlreadyLive ? [triggerEntity] : [],
        variables: [],
      },
      workspace: {
        tags: mockWorkspaceDiffHasExtraChanges ? [tagEntity, fakeTagEntity('tag-otro', '[Agent] otro tag')] : [tagEntity],
        triggers: [triggerEntity],
        variables: [],
      },
      delta: null,
      customHtmlDiffs: [],
      pauseReasons: {},
    };
  }),
}));
vi.mock('../src/mcp/tools/gtm.tools.js', () => ({
  gtm_create_version: vi.fn(async () => ({ containerVersionId: 'v-sdk-install' })),
  gtm_publish_version: vi.fn(async () => ({ published: true })),
}));

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, gtmPropertyRoles, propertyAccess, member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { gtm_create_version, gtm_publish_version } from '../src/mcp/tools/gtm.tools.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';

const SESSION_EMAIL = 'test-sdk-install-route@ejemplo.com';
const ORG_ID = 'org-sdk-install-route-test';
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

async function insertProperty(
  alias: string,
  role: 'viewer' | 'editor' | 'approver',
  trackingSdkTagId: string | null = null
): Promise<void> {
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
    role,
    createdAt: new Date(),
  });
  // El SDK solo va en constructores confirmados (gtm/container-roles.ts): estos
  // tests prueban la instalación en sí, así que la propiedad ya es uno.
  await db.insert(gtmPropertyRoles).values({
    propertyAlias: alias,
    builder: true,
    scopeType: 'domain',
    scopeHost: `${alias}.com`,
    scopeRoutes: [],
    roleConfirmedAt: new Date(),
    confirmedBy: SESSION_EMAIL,
    updatedAt: new Date(),
  });
}

beforeAll(async () => {
  AUTH_HEADERS = await loginAs(SESSION_EMAIL);
  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;
  await db.insert(organization).values({ id: ORG_ID, name: 'Org sdk-install route', slug: ORG_ID, createdAt: new Date() });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
  await db.insert(member).values({ id: 'member-sdk-install-route', organizationId: ORG_ID, userId: SESSION_USER_ID, role: 'admin', createdAt: new Date() });
});

beforeEach(() => {
  mockTrackingSdkUrl = 'https://sdk.example.com/v1/tracking-sdk.js';
  mockWorkspaceDiffHasExtraChanges = false;
  mockTriggerAlreadyLive = false;
  mockTagAlreadyLive = false;
  vi.mocked(gtm_create_version).mockClear();
  vi.mocked(gtm_publish_version).mockClear();
  fakeClient.listTags.mockReset().mockResolvedValue([]);
  fakeClient.listTriggers
    .mockReset()
    .mockResolvedValue([{ triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' }]);
  fakeClient.listWorkspaces.mockReset().mockResolvedValue([{ workspaceId: 'ws-default', name: 'Default Workspace' }] as never);
  fakeClient.createWorkspace.mockReset().mockResolvedValue('ws-sdk-aislado' as never);
  fakeClient.createTag.mockClear();
});

describe('POST /api/properties/:propertyAlias/sdk-install', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: '/api/properties/cualquiera/sdk-install' });
    expect(response.statusCode).toBe(401);
  });

  it('editor no puede ejecutarlo: publica en GTM, exige approver+', async () => {
    const alias = `sdk-install-editor-${Math.random()}`;
    await insertProperty(alias, 'editor');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(401);
    expect(gtm_create_version).not.toHaveBeenCalled();
    expect(gtm_publish_version).not.toHaveBeenCalled();
  });

  it('viewer no puede ejecutarlo (se necesita approver+)', async () => {
    const alias = `sdk-install-viewer-${Math.random()}`;
    await insertProperty(alias, 'viewer');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(401);
  });

  it('sin TRACKING_SDK_URL configurada, devuelve status sdk-not-configured (nunca un error genérico)', async () => {
    mockTrackingSdkUrl = undefined;
    const alias = `sdk-install-sin-url-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'sdk-not-configured' });
  });

  it('si el tag ya existe Y ya está publicado (en `live`), devuelve already-installed sin volver a crear ni publicar nada', async () => {
    fakeClient.listTags.mockResolvedValue([
      {
        tagId: 'tag-sdk',
        name: '[Agent] SDK de Tracking',
        firingTriggerId: ['trg-init'],
        parameter: [{ type: 'template', key: 'html', value: buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js') }],
      },
    ] as never);
    mockTagAlreadyLive = true;
    const alias = `sdk-install-ya-existe-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'already-installed', tagId: 'tag-sdk' });
    expect(fakeClient.createTag).not.toHaveBeenCalled();
    expect(gtm_create_version).not.toHaveBeenCalled();
    expect(gtm_publish_version).not.toHaveBeenCalled();
    // Fila vieja (trackingSdkTagId todavía null en insertProperty de arriba)
    // — se completa acá para que el atajo durable empiece a funcionar desde
    // la próxima vez, ver el comentario en installAndPublishTrackingSdk.
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(row?.trackingSdkTagId).toBe('tag-sdk');
  });

  // Bug real corregido (2026-09-14), encontrado por el usuario contra una
  // propiedad real ("Sitio de prueba"): "Verificar" creaba SIEMPRE un
  // workspace aislado nuevo, incluso después de un publish exitoso — porque
  // GTM borra el workspace de origen como efecto colateral de
  // `workspaces.create_version` (documentado en la propia librería
  // `googleapis`), así que el workspace aislado ya no estaba para
  // encontrarlo, y cada click de "Verificar" terminaba creando OTRO
  // workspace vacío (nada instalado ahí, el tag real seguía publicado en un
  // workspace que ya no existía). Con `trackingSdkTagId` guardado (durable,
  // sobrevive al borrado del workspace), ni siquiera se llama a
  // getOrCreateSdkWorkspace/listWorkspaces.
  it('con trackingSdkTagId ya guardado y todavía publicado, devuelve already-installed SIN tocar workspaces (el workspace aislado ya no existe, GTM lo borró al publicar)', async () => {
    mockTagAlreadyLive = true;
    const alias = `sdk-install-durable-ya-instalado-${Math.random()}`;
    await insertProperty(alias, 'approver', 'tag-sdk');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'already-installed', tagId: 'tag-sdk' });
    expect(fakeClient.listWorkspaces).not.toHaveBeenCalled();
    expect(fakeClient.createWorkspace).not.toHaveBeenCalled();
    expect(fakeClient.createTag).not.toHaveBeenCalled();
    expect(gtm_create_version).not.toHaveBeenCalled();
    expect(gtm_publish_version).not.toHaveBeenCalled();
  });

  it('con trackingSdkTagId guardado pero ya no publicado (alguien lo borró a mano en GTM), lo reinstala y republica', async () => {
    // mockTagAlreadyLive queda en false: getLiveVersion ya no lo devuelve.
    const alias = `sdk-install-durable-desinstalado-${Math.random()}`;
    await insertProperty(alias, 'approver', 'tag-sdk-viejo');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(fakeClient.createWorkspace).toHaveBeenCalled();
    expect(gtm_publish_version).toHaveBeenCalled();
  });

  // Bug real corregido (2026-09-14), encontrado por el usuario contra una
  // propiedad real ("Sitio de prueba"): el tag había quedado creado por una
  // corrida anterior (bloqueada por el bug del trigger, ya corregido arriba)
  // pero NUNCA publicado. Antes, volver a apretar "Verificar SDK" mostraba
  // "already-installed" (→ "SDK fue instalado" en el frontend) sin haber
  // publicado nada — un mensaje falso. Ahora, si el tag existe pero no está
  // en `live`, sigue intentando publicarlo.
  it('si el tag ya existe pero TODAVÍA no está publicado, lo publica en vez de decir que ya estaba instalado', async () => {
    fakeClient.listTags.mockResolvedValue([
      {
        tagId: 'tag-sdk',
        name: '[Agent] SDK de Tracking',
        firingTriggerId: ['trg-init'],
        parameter: [{ type: 'template', key: 'html', value: buildTrackingSdkTagHtml('https://sdk.example.com/v1/tracking-sdk.js') }],
      },
    ] as never);
    // mockTagAlreadyLive queda en false (default de beforeEach): el tag está
    // en el workspace pero no en `live` — exactamente el caso real.
    const alias = `sdk-install-existe-sin-publicar-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(fakeClient.createTag).not.toHaveBeenCalled();
    expect(gtm_publish_version).toHaveBeenCalled();
  });

  // Pedido explícito (2026-09-14): "debe detectar si está instalado o no...
  // por si en algún momento lo borran de GTM" — `ensureTrackingSdkInstalled`
  // busca el tag POR NOMBRE en el workspace aislado en cada corrida, nunca
  // confía en un estado guardado acá; si alguien lo borró a mano en GTM, acá
  // no aparece en `listTags` (mismo mock que "no instalado todavía") y se
  // vuelve a crear y publicar solo, sin intervención humana.
  it('si el tag fue borrado de GTM (ya no aparece en listTags), lo detecta y lo vuelve a crear y publicar', async () => {
    fakeClient.listTags.mockResolvedValue([]); // ya es el default, explícito acá para dejar el caso documentado
    const alias = `sdk-install-borrado-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(fakeClient.createTag).toHaveBeenCalled();
    expect(gtm_publish_version).toHaveBeenCalled();
  });

  // Bug real corregido (2026-09-14), encontrado por el usuario contra
  // "Sitio de prueba" (GTM-PRUEBA01), causa raíz REAL del "sigue sin
  // publicar ni crear el tag": el workspace aislado del SDK no arranca
  // vacío — es una copia de TODO lo que ya está publicado en el contenedor,
  // así que `listTags` sobre él devuelve también tags preexistentes sin
  // ninguna relación con el SDK (acá, un tag real de "Sitio de prueba" que
  // oculta un badge del builder del sitio). Una versión anterior de
  // `ensureTrackingSdkInstalled` (con `exclusiveWorkspace: true`) confundía
  // CUALQUIER tag `html` presente con "el SDK, renombrado" — nunca creaba el
  // tag/trigger real, y encima quedaba guardado el tagId ajeno como si fuera
  // el del SDK (`trackingSdkTagId`), envenenando el atajo durable para
  // siempre: cada click siguiente de "Verificar" decía "SDK instalado" sin
  // tocar GTM para nada, porque el tag ajeno (real, de otra función) seguía
  // publicado. Ahora el match es SOLO por nombre exacto — un tag preexistente
  // sin relación nunca se confunde con el SDK, sin importar su tipo.
  it('un tag `html` preexistente y sin relación en el workspace (el workspace no arranca vacío) NUNCA se confunde con el SDK — crea el suyo propio y lo publica', async () => {
    fakeClient.listTags.mockResolvedValue([
      { tagId: 'tag-badge-remover', name: 'HTML personalizado', type: 'html', firingTriggerId: ['trg-otro'] },
    ] as never);
    const alias = `sdk-install-tag-ajeno-preexistente-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(fakeClient.createTag).toHaveBeenCalled();
    expect(gtm_publish_version).toHaveBeenCalled();
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(row?.trackingSdkTagId).toBe('tag-sdk');
  });

  it('workspace limpio: instala Y publica, devuelve installed-and-published con el containerVersionId real', async () => {
    const alias = `sdk-install-limpio-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(gtm_publish_version).toHaveBeenCalled();
    // Se guarda DESPUÉS de publicar — es la única referencia durable que le
    // queda al sistema una vez que GTM borra el workspace aislado.
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias));
    expect(row?.trackingSdkTagId).toBe('tag-sdk');
  });

  // Pedido explícito (2026-09-14): el SDK nunca comparte workspace con lo
  // que el chat vaya acumulando — usa su propio workspace aislado, creado
  // (o reusado) por nombre fijo, nunca el "Default Workspace".
  it('usa un workspace aislado propio, nunca el workspace por defecto', async () => {
    const alias = `sdk-install-workspace-aislado-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(fakeClient.getOrCreateDefaultWorkspace).not.toHaveBeenCalled();
    expect(fakeClient.createWorkspace).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('Instalación del SDK'));
    expect(fakeClient.listTags).toHaveBeenCalledWith(expect.anything(), 'ws-sdk-aislado');
  });

  it('bug real corregido: el trigger de inicialización ya estaba en el workspace SIN publicar (reusado, no creado) — igual publica automáticamente', async () => {
    // mockTriggerAlreadyLive queda en false (default de beforeEach): el
    // trigger está en `workspace.triggers` pero NO en `live.triggers`,
    // exactamente el escenario real que bloqueaba la publicación antes del fix.
    const alias = `sdk-install-trigger-sin-publicar-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-and-published', tagId: 'tag-sdk', containerVersionId: 'v-sdk-install' });
    expect(gtm_publish_version).toHaveBeenCalled();
  });

  // Red de seguridad, no el camino esperado: como el SDK vive en su propio
  // workspace aislado (nada más lo toca), esto en la práctica no debería
  // pasar nunca — pero el guard sigue corriendo igual (nunca se saltea, ver
  // SECURITY.md) por si alguna vez pasa algo genuinamente anómalo.
  it('(caso anómalo, defensivo) si el diff igual muestra otro cambio sin revisar: instala pero NO publica, devuelve installed-not-published', async () => {
    mockWorkspaceDiffHasExtraChanges = true;
    const alias = `sdk-install-sucio-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'installed-not-published', tagId: 'tag-sdk' });
    expect(gtm_publish_version).not.toHaveBeenCalled();
  });

  it('un error real de GTM se propaga como error HTTP, nunca se traga en silencio', async () => {
    fakeClient.listTriggers.mockRejectedValueOnce(new Error('GTM caído'));
    const alias = `sdk-install-error-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  });
});

// Pedido explícito (2026-09-14): "si está instalado en detalle de propiedad
// debería estar instalado, de lo contrario debe salir NO instalado" — el
// popup necesita el estado real sin depender de apretar el botón. Nunca muta
// nada: ni crea el workspace aislado ni instala/publica.
describe('GET /api/properties/:propertyAlias/sdk-install (estado, solo lectura)', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/properties/cualquiera/sdk-install' });
    expect(response.statusCode).toBe(401);
  });

  it('viewer SÍ puede consultarlo (a diferencia del POST, que exige approver+)', async () => {
    const alias = `sdk-status-viewer-${Math.random()}`;
    await insertProperty(alias, 'viewer');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.statusCode).toBe(200);
  });

  it('sin TRACKING_SDK_URL configurada, devuelve sdk-not-configured', async () => {
    mockTrackingSdkUrl = undefined;
    const alias = `sdk-status-sin-url-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'sdk-not-configured' });
  });

  it('si el workspace aislado todavía no existe, devuelve not-installed SIN crearlo', async () => {
    const alias = `sdk-status-sin-workspace-${Math.random()}`;
    await insertProperty(alias, 'approver');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'not-installed' });
    expect(fakeClient.createWorkspace).not.toHaveBeenCalled();
  });

  it('con trackingSdkTagId guardado pero ya no presente en `live` (alguien lo borró a mano en GTM), devuelve not-installed', async () => {
    // mockTagAlreadyLive queda en false (default): getLiveVersion no lo devuelve.
    const alias = `sdk-status-sin-publicar-${Math.random()}`;
    await insertProperty(alias, 'approver', 'tag-sdk');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'not-installed' });
  });

  it('si el tag guardado en trackingSdkTagId está publicado de verdad (en `live`), devuelve installed', async () => {
    mockTagAlreadyLive = true;
    const alias = `sdk-status-instalado-${Math.random()}`;
    // Bug real corregido (2026-09-14): antes esto se resolvía re-listando el
    // workspace aislado del SDK — pero GTM lo borra apenas se publica (ver
    // comentario largo en getTrackingSdkStatus), así que la única fuente de
    // verdad durable es `trackingSdkTagId` (guardado la primera vez que se
    // publicó con éxito) contra la última versión publicada real.
    await insertProperty(alias, 'approver', 'tag-sdk');
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/properties/${alias}/sdk-install`, headers: AUTH_HEADERS });

    expect(response.json()).toEqual({ status: 'installed' });
  });
});
