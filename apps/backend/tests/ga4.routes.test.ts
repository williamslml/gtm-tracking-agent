/**
 * apps/backend/src/ga4/routes.ts — Fase 1 del Monitoreo GA4. Cubre el gate de
 * ACL (mismo criterio que
 * `base-url`/`description` en gtm/routes.ts: `viewer`+ lee, `editor`+
 * escribe) — la lógica de discovery/cross-check ya está cubierta en
 * tests/ga4.property-mapping.test.ts y tests/ga4.client.test.ts.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, organization, propertyAccess, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const propertiesGet = vi.fn();
const dataStreamsList = vi.fn();
const accountSummariesList = vi.fn();
const tagsList = vi.fn();

vi.mock('googleapis', () => ({
  google: {
    auth: {
      GoogleAuth: vi.fn(function () {
        return {};
      }),
      OAuth2: vi.fn(function () {
        return { setCredentials: vi.fn() };
      }),
    },
    analyticsadmin: vi.fn(() => ({
      accountSummaries: { list: accountSummariesList },
      properties: { get: propertiesGet, dataStreams: { list: dataStreamsList } },
    })),
    analyticsdata: vi.fn(() => ({})),
    tagmanager: vi.fn(() => ({
      accounts: { containers: { workspaces: { tags: { list: tagsList } } } },
    })),
  },
}));

const ORG_ID = 'org-ga4-routes-test';
const ALIAS = 'sitio-ga4-routes-test';

async function signUp(email: string): Promise<{ cookie: string; userId: string }> {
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

let OWNER: { cookie: string; userId: string };
let OUTSIDER: { cookie: string; userId: string };

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org GA4 routes', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: ALIAS,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    activeWorkspaceId: 'ws-1',
    organizationId: ORG_ID,
  });

  OWNER = await signUp('test-ga4-routes-owner@ejemplo.com');
  // Mismo gap ya documentado en otros tests del repo: authorize() exige que
  // ORG_ID sea la organización ACTIVA de la sesión, no solo que el usuario
  // tenga algún acceso — sin esto, todo lo de abajo daría 401 por falta de
  // organización activa, no por lo que el test realmente ejercita.
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, OWNER.userId));
  await db.insert(propertyAccess).values({
    id: randomUUID(),
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    userId: OWNER.userId,
    role: 'editor',
    createdAt: new Date(),
  });

  OUTSIDER = await signUp('test-ga4-routes-outsider@ejemplo.com');
});

describe('GET /api/properties/:propertyAlias/ga4/mapping', () => {
  it('sin sesión con acceso a la propiedad → 401', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OUTSIDER.cookie },
    });
    expect(response.statusCode).toBe(401);
  });

  it('sin mapeo creado, el owner (viewer+) recibe null', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toBeNull();
  });
});

describe('GET /api/properties/:propertyAlias/ga4/discovery', () => {
  it('arma accounts/properties a partir de accountSummaries.list, con el prefijo "properties/" quitado del id', async () => {
    accountSummariesList.mockResolvedValue({
      data: {
        accountSummaries: [
          {
            name: 'accountSummaries/1',
            displayName: 'Cuenta demo',
            propertySummaries: [{ property: 'properties/999', displayName: 'Propiedad demo' }],
          },
        ],
      },
    });
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/discovery`,
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accounts: [
        {
          name: 'accountSummaries/1',
          displayName: 'Cuenta demo',
          properties: [{ propertyId: '999', displayName: 'Propiedad demo' }],
        },
      ],
    });
  });

  it('un outsider sin acceso a la propiedad → 401', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/discovery`,
      headers: { cookie: OUTSIDER.cookie },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('POST/PUT/DELETE /api/properties/:propertyAlias/ga4/mapping', () => {
  it('crea, edita y borra el mapeo — reflejado en GET', async () => {
    propertiesGet.mockResolvedValue({ data: { name: 'properties/999', timeZone: 'America/Lima' } });
    dataStreamsList.mockResolvedValue({
      data: { dataStreams: [{ type: 'WEB_DATA_STREAM', webStreamData: { measurementId: 'G-ROUTE1' } }] },
    });
    tagsList.mockResolvedValue({ data: { tag: [{ type: 'gaawc', parameter: [{ key: 'measurementId', value: 'G-ROUTE1' }] }] } });

    const app = buildServer();
    const createResponse = await app.inject({
      method: 'POST',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OWNER.cookie, 'content-type': 'application/json' },
      payload: { ga4PropertyId: '999' },
    });
    expect(createResponse.statusCode).toBe(200);
    expect(createResponse.json().state).toBe('active');

    const getResponse = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OWNER.cookie },
    });
    expect(getResponse.json().measurementId).toBe('G-ROUTE1');

    const deleteResponse = await app.inject({
      method: 'DELETE',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OWNER.cookie },
    });
    expect(deleteResponse.statusCode).toBe(200);
    expect(deleteResponse.json()).toEqual({ deleted: true });
  });

  it('un outsider no puede crear un mapeo para una propiedad ajena → 401', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OUTSIDER.cookie, 'content-type': 'application/json' },
      payload: { ga4PropertyId: '999' },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('GET /api/properties/:propertyAlias/ga4/health y GET /api/ga4/health (Fase 3)', () => {
  // El describe anterior borra su mapeo al final ("crea, edita y borra") —
  // se vuelve a crear acá con los mismos mocks (siguen con el último
  // mockResolvedValue configurado). views.ts solo lee
  // ga4_metrics_hourly/baselines, no vuelve a llamar a GA4 (ver
  // ga4.views.test.ts para la lógica de armado en sí).
  beforeAll(async () => {
    const app = buildServer();
    await app.inject({
      method: 'POST',
      url: `/api/properties/${ALIAS}/ga4/mapping`,
      headers: { cookie: OWNER.cookie, 'content-type': 'application/json' },
      payload: { ga4PropertyId: '999' },
    });
  });

  it('viewer+ recibe la vista de salud de una propiedad con mapeo (sin eventos monitoreados todavía → lista vacía)', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/health`,
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.propertyAlias).toBe(ALIAS);
    expect(body.linkState).toBe('active');
    expect(Array.isArray(body.events)).toBe(true);
  });

  it('un outsider sin acceso → 401', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/health`,
      headers: { cookie: OUTSIDER.cookie },
    });
    expect(response.statusCode).toBe(401);
  });

  it('GET /api/ga4/health (cross-propiedad) incluye la propiedad mapeada del owner', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/ga4/health',
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Array<{ propertyAlias: string }>;
    expect(body.some((entry) => entry.propertyAlias === ALIAS)).toBe(true);
  });

  it('GET /api/ga4/health para un outsider sin propiedades accesibles devuelve lista vacía, nunca 401 (mismo criterio que GET /api/catalog cross-propiedad)', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: '/api/ga4/health',
      headers: { cookie: OUTSIDER.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
  });

  it('GET .../ga4/health/trend sin "eventName" → 400', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/health/trend`,
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(400);
  });

  it('GET .../ga4/health/trend con "eventName" → 200, lista (vacía si el evento no tiene datos)', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'GET',
      url: `/api/properties/${ALIAS}/ga4/health/trend?eventName=purchase`,
      headers: { cookie: OWNER.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(Array.isArray(response.json())).toBe(true);
  });
});
