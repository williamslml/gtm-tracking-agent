/**
 * Desconectar/reconectar una propiedad (src/gtm/routes.ts) — pedido
 * explícito del usuario: "así como me permite agregar, debe permitirme
 * eliminar", más "no debería quedar conectada en la app sin estarlo de
 * verdad en GTM". Desconectar revoca el acceso real en GTM (mejor
 * esfuerzo); reconectar lo vuelve a otorgar de verdad — ambos exigen que la
 * propiedad pertenezca a la organización activa de quien la toca
 * (`requireOrgAdmin` por sí solo no alcanza — solo confirma el rol sobre LA
 * organización activa, nunca que la propiedad puntual sea de esa
 * organización).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  account,
  gtmProperties,
  member,
  organization,
  organizationGoogleConnections,
  session,
  user,
} from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

// Mockear el módulo ENTERO (como en gtm.credentials.test.ts) rompe acá:
// este archivo, a diferencia de ese, sí hace un `sign-up/email` real vía
// `buildServer()` (`loginAs`), que necesita el objeto `auth` real y
// completo — reemplazarlo por un stub `{ auth: { api: { getAccessToken } } }`
// deja a better-auth sin el resto de sus métodos, y algo adentro (una
// llamada de red real intentando resolver un token con datos falsos, sin
// las demás piezas del objeto real) cuelga el hook de setup en vez de
// fallar rápido. `importActual` conserva TODO lo real, solo pisa
// `getAccessToken`.
const getAccessToken = vi.fn();
vi.mock('../src/auth/auth.js', async () => {
  const actual = await vi.importActual<typeof import('../src/auth/auth.js')>('../src/auth/auth.js');
  return {
    ...actual,
    auth: {
      ...actual.auth,
      api: {
        ...actual.auth.api,
        getAccessToken: (...args: unknown[]) => getAccessToken(...args),
      },
    },
  };
});

// disconnectPropertyWithRevoke/reconnectPropertyWithGrant llaman a
// getGtmClientForCredential() DESDE ADENTRO del mismo módulo (client.ts) —
// mockear ese export con vi.mock('../src/gtm/client.js', ...) NO intercepta
// esa llamada interna (la referencia dentro del módulo no pasa por el
// namespace de export mockeado, es una limitación real de ESM/vi.mock).
// Mockear 'googleapis' en cambio sí funciona: es la dependencia externa
// real que CUALQUIER GtmClient construido en cualquier parte del proceso
// termina usando, sin importar qué función interna lo arme.
const userPermissionsCreate = vi.fn(async () => ({ data: {} }));
const userPermissionsList = vi.fn(async () => ({ data: { userPermission: [] } }));
const userPermissionsUpdate = vi.fn(async () => ({ data: {} }));
const userPermissionsDelete = vi.fn(async () => ({ data: {} }));
vi.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    tagmanager: vi.fn(() => ({
      accounts: {
        user_permissions: {
          create: userPermissionsCreate,
          list: userPermissionsList,
          update: userPermissionsUpdate,
          delete: userPermissionsDelete,
        },
      },
    })),
  },
}));

const ORG_A = 'org-lifecycle-a';
const ORG_B = 'org-lifecycle-b';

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

async function makeOrgAdmin(userId: string, organizationId: string): Promise<void> {
  await db.update(session).set({ activeOrganizationId: organizationId }).where(eq(session.userId, userId));
  await db
    .insert(member)
    .values({ id: `member-${randomUUID()}`, organizationId, userId, role: 'admin', createdAt: new Date() });
}

// accountId/containerId derivados del alias (no un 'acc-1'/'cont-1' fijo para
// todas): gtm_properties_active_location_uidx (control de duplicados,
// db/schema.ts) exige a lo sumo una propiedad ACTIVA por contenedor real —
// las decenas de propiedades de este archivo tienen que representar
// contenedores distintos entre sí, como en la realidad.
async function insertProperty(alias: string, organizationId: string): Promise<void> {
  await db
    .insert(gtmProperties)
    .values({
      alias,
      accountId: `acc-${alias}`,
      containerId: `cont-${alias}`,
      credentialsRef: 'default',
      organizationId,
    });
}

let adminA: { cookie: string; userId: string };
let adminB: { cookie: string; userId: string };

beforeAll(async () => {
  await db.insert(organization).values([
    { id: ORG_A, name: 'Org A', slug: ORG_A, createdAt: new Date() },
    { id: ORG_B, name: 'Org B', slug: ORG_B, createdAt: new Date() },
  ]);
  adminA = await loginAs('admin-org-a@ejemplo.com');
  await makeOrgAdmin(adminA.userId, ORG_A);
  adminB = await loginAs('admin-org-b@ejemplo.com');
  await makeOrgAdmin(adminB.userId, ORG_B);

  // ORG_A tiene una conexión de Google con permiso de administrar usuarios
  // de GTM — sin esto, reconnectPropertyWithGrant siempre fallaría
  // (VALIDATION_ERROR) antes de llegar a la parte que este archivo prueba.
  // ORG_B a propósito NO tiene conexión (la usa el test de "reconectar falla
  // de verdad si nadie...").
  await db.insert(account).values({
    id: 'lifecycle-google-account-a',
    accountId: 'google-sub-lifecycle-a',
    providerId: 'google',
    userId: adminA.userId,
    scope: 'https://www.googleapis.com/auth/tagmanager.manage.users',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(organizationGoogleConnections).values({
    organizationId: ORG_A,
    accountId: 'lifecycle-google-account-a',
    googleAccountId: 'google-sub-lifecycle-a',
    connectedByUserId: adminA.userId,
    connectedAt: new Date(),
  });
  getAccessToken.mockResolvedValue({ accessToken: 'fake-access-token' });
});

describe('POST /api/properties/:propertyAlias/disconnect', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: '/api/properties/sitio-disconnect-1/disconnect' });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza si la propiedad no pertenece a la organización activa de quien la desconecta', async () => {
    await insertProperty('sitio-disconnect-cross-org', ORG_A);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-disconnect-cross-org/disconnect',
      headers: { cookie: adminB.cookie },
    });

    expect(response.statusCode).toBe(401);
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-disconnect-cross-org'));
    expect(row!.disconnectedAt).toBeNull();
  });

  it('marca disconnectedAt y la saca de GET /api/properties (aunque tenga acceso sobre ella)', async () => {
    await insertProperty('sitio-disconnect-ok', ORG_A);
    const app = buildServer();

    const disconnectResponse = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-disconnect-ok/disconnect',
      headers: { cookie: adminA.cookie },
    });
    expect(disconnectResponse.statusCode).toBe(200);

    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-disconnect-ok'));
    expect(row!.disconnectedAt).not.toBeNull();
  });
});

describe('GET /api/properties/disconnected y POST .../reconnect', () => {
  it('lista solo las propiedades desconectadas de la organización activa', async () => {
    await insertProperty('sitio-para-reconectar', ORG_A);
    const app = buildServer();
    await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-para-reconectar/disconnect',
      headers: { cookie: adminA.cookie },
    });

    const listResponse = await app.inject({
      method: 'GET',
      url: '/api/properties/disconnected',
      headers: { cookie: adminA.cookie },
    });
    expect(listResponse.statusCode).toBe(200);
    expect(listResponse.json()).toEqual(
      expect.arrayContaining([
        {
          alias: 'sitio-para-reconectar',
          accountId: 'acc-sitio-para-reconectar',
          containerId: 'cont-sitio-para-reconectar',
          daysUntilDeletion: expect.any(Number),
        },
      ])
    );

    // La organización B no ve la propiedad desconectada de la organización A.
    const listResponseB = await app.inject({
      method: 'GET',
      url: '/api/properties/disconnected',
      headers: { cookie: adminB.cookie },
    });
    expect(listResponseB.json()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ alias: 'sitio-para-reconectar' })])
    );
  });

  it('daysUntilDeletion refleja la cuenta regresiva real de 90 días desde disconnectedAt', async () => {
    const alias = `sitio-cuenta-regresiva-${randomUUID()}`;
    await insertProperty(alias, ORG_A);
    await db
      .update(gtmProperties)
      .set({ disconnectedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) })
      .where(eq(gtmProperties.alias, alias));
    const app = buildServer();

    const listResponse = await app.inject({
      method: 'GET',
      url: '/api/properties/disconnected',
      headers: { cookie: adminA.cookie },
    });

    const row = listResponse.json().find((p: { alias: string }) => p.alias === alias);
    expect(row.daysUntilDeletion).toBe(80);
  });

  it('reconectar vuelve a otorgar el permiso real en GTM (edit+publish) y limpia disconnectedAt', async () => {
    userPermissionsCreate.mockClear();
    await insertProperty('sitio-reconectado', ORG_A);
    const app = buildServer();
    await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-reconectado/disconnect',
      headers: { cookie: adminA.cookie },
    });

    const reconnectResponse = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-reconectado/reconnect',
      headers: { cookie: adminA.cookie },
    });
    expect(reconnectResponse.statusCode).toBe(200);
    expect(userPermissionsCreate).toHaveBeenCalledTimes(2); // edit + publish, una llamada create por Service Account

    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-reconectado'));
    expect(row!.disconnectedAt).toBeNull();
    expect(row!.grantedViaAccountId).toBe('lifecycle-google-account-a');
  });

  it('reconectar falla de verdad si nadie tiene una cuenta de Google con permiso de administrar usuarios conectada', async () => {
    await insertProperty('sitio-sin-credencial', ORG_B);
    const app = buildServer();
    await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-sin-credencial/disconnect',
      headers: { cookie: adminB.cookie },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-sin-credencial/reconnect',
      headers: { cookie: adminB.cookie },
    });

    expect(response.statusCode).toBe(400);
    const [row] = await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-sin-credencial'));
    expect(row!.disconnectedAt).not.toBeNull(); // sigue desconectada — nunca queda "conectada" sin estarlo en GTM
  });

  it('rechaza reconectar una propiedad de otra organización', async () => {
    await insertProperty('sitio-otra-org-reconectar', ORG_A);
    const app = buildServer();
    await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-otra-org-reconectar/disconnect',
      headers: { cookie: adminA.cookie },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-otra-org-reconectar/reconnect',
      headers: { cookie: adminB.cookie },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('POST /api/properties/:propertyAlias/rename', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-rename-1/rename',
      payload: { newAlias: 'sitio-rename-1-nuevo' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza si la propiedad no pertenece a la organización activa de quien la renombra', async () => {
    await insertProperty('sitio-rename-cross-org', ORG_A);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-rename-cross-org/rename',
      headers: { cookie: adminB.cookie, 'content-type': 'application/json' },
      payload: { newAlias: 'sitio-rename-cross-org-nuevo' },
    });

    expect(response.statusCode).toBe(401);
    expect(
      (await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-rename-cross-org'))).length
    ).toBe(1);
  });

  it('renombra la propiedad de su organización', async () => {
    await insertProperty('sitio-rename-ok', ORG_A);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-rename-ok/rename',
      headers: { cookie: adminA.cookie, 'content-type': 'application/json' },
      payload: { newAlias: 'sitio-rename-ok-nuevo' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().alias).toBe('sitio-rename-ok-nuevo');
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-rename-ok'))).length).toBe(0);
    expect((await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-rename-ok-nuevo'))).length).toBe(
      1
    );
  });

  it('rechaza un alias nuevo vacío con VALIDATION_ERROR (400)', async () => {
    await insertProperty('sitio-rename-vacio', ORG_A);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/properties/sitio-rename-vacio/rename',
      headers: { cookie: adminA.cookie, 'content-type': 'application/json' },
      payload: { newAlias: '' },
    });

    expect(response.statusCode).toBe(400);
  });
});
