/**
 * GET/POST/PUT/DELETE /api/organizations/active/knowledge/...
 * (src/gtm/knowledge-routes.ts) — lectura para cualquier sesión con
 * organización activa (la necesita el chat), escritura solo owner/admin,
 * mismo criterio que tag-placement-routes.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { member, organization, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const SESSION_EMAIL = 'test-knowledge-routes@ejemplo.com';
const ORG_ID = 'org-knowledge-routes-test';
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

  await db.insert(organization).values({ id: ORG_ID, name: 'Org knowledge routes', slug: ORG_ID, createdAt: new Date() });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
});

describe('GET /api/organizations/active/knowledge', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/organizations/active/knowledge' });
    expect(response.statusCode).toBe(401);
  });

  it('cualquier sesión con organización activa puede leerla (sin rol admin)', async () => {
    await db.insert(member).values({
      id: 'member-knowledge-plain',
      organizationId: ORG_ID,
      userId: SESSION_USER_ID,
      role: 'member',
      createdAt: new Date(),
    });
    const app = buildServer();

    const response = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/knowledge',
      headers: AUTH_HEADERS,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ events: [], parameters: [] });
    await db.delete(member).where(eq(member.id, 'member-knowledge-plain'));
  });
});

describe('POST/PUT/DELETE /api/organizations/active/knowledge/events', () => {
  it('rechaza a un miembro sin rol owner/admin', async () => {
    await db.insert(member).values({
      id: 'member-knowledge-plain-2',
      organizationId: ORG_ID,
      userId: SESSION_USER_ID,
      role: 'member',
      createdAt: new Date(),
    });
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/events',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'purchase', description: 'compra confirmada' },
    });

    expect(response.statusCode).toBe(401);
    await db.delete(member).where(eq(member.id, 'member-knowledge-plain-2'));
  });

  it('admin de organización puede crear, editar y borrar un evento', async () => {
    await db.insert(member).values({
      id: 'member-knowledge-admin',
      organizationId: ORG_ID,
      userId: SESSION_USER_ID,
      role: 'admin',
      createdAt: new Date(),
    });
    const app = buildServer();

    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/events',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'generate_lead', description: 'envió un formulario de contacto' },
    });
    expect(createResponse.statusCode).toBe(200);
    const created = createResponse.json();

    const updateResponse = await app.inject({
      method: 'PUT',
      url: `/api/organizations/active/knowledge/events/${created.id}`,
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'generate_lead', description: 'envió cualquier formulario de contacto del sitio' },
    });
    expect(updateResponse.statusCode).toBe(200);
    expect(updateResponse.json().description).toBe('envió cualquier formulario de contacto del sitio');

    const deleteResponse = await app.inject({
      method: 'DELETE',
      url: `/api/organizations/active/knowledge/events/${created.id}`,
      headers: AUTH_HEADERS,
    });
    expect(deleteResponse.statusCode).toBe(200);

    const getResponse = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/knowledge',
      headers: AUTH_HEADERS,
    });
    expect(getResponse.json().events.some((e: { id: string }) => e.id === created.id)).toBe(false);
  });

  it('rechaza un body sin description', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/events',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'sin_descripcion' },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('POST /api/organizations/active/knowledge/parameters', () => {
  it('admin de organización puede crear un parámetro', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/parameters',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'currency', description: 'código ISO de moneda, ej. ARS' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: 'currency', type: null });
  });

  it('acepta un `type` válido y lo devuelve', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/parameters',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'value', description: 'monto en la moneda local', type: 'currency' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: 'value', type: 'currency' });
  });

  it('rechaza un `type` que no es ninguno de los 5 valores permitidos', async () => {
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/parameters',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'value', description: 'monto en la moneda local', type: 'boolean' },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('POST/DELETE /api/organizations/active/knowledge/events/:eventId/parameters', () => {
  it('admin de organización asocia y desasocia un parámetro a un evento', async () => {
    const app = buildServer();
    const eventResponse = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/events',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'refund', description: 'reembolso' },
    });
    const event = eventResponse.json();
    const paramResponse = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/parameters',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { name: 'refund_amount', description: 'monto devuelto' },
    });
    const parameter = paramResponse.json();

    const linkResponse = await app.inject({
      method: 'POST',
      url: `/api/organizations/active/knowledge/events/${event.id}/parameters`,
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { parameterId: parameter.id },
    });
    expect(linkResponse.statusCode).toBe(200);

    const getResponse = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/knowledge',
      headers: AUTH_HEADERS,
    });
    const foundEvent = getResponse
      .json()
      .events.find((e: { id: string }) => e.id === event.id);
    expect(foundEvent.parameters).toMatchObject([{ id: parameter.id, name: 'refund_amount' }]);

    const unlinkResponse = await app.inject({
      method: 'DELETE',
      url: `/api/organizations/active/knowledge/events/${event.id}/parameters/${parameter.id}`,
      headers: AUTH_HEADERS,
    });
    expect(unlinkResponse.statusCode).toBe(200);

    const getAfterUnlink = await app.inject({
      method: 'GET',
      url: '/api/organizations/active/knowledge',
      headers: AUTH_HEADERS,
    });
    expect(
      getAfterUnlink.json().events.find((e: { id: string }) => e.id === event.id).parameters
    ).toEqual([]);
  });

  it('rechaza asociar sin rol owner/admin de organización', async () => {
    // Un test anterior ("admin de organización puede crear, editar y borrar
    // un evento") dejó a SESSION_USER_ID como admin de ORG_ID a propósito
    // (patrón ya establecido en este archivo, reusado por los tests
    // siguientes) — para este chequeo negativo hay que sacarle ese rol antes.
    await db.delete(member).where(eq(member.organizationId, ORG_ID));
    await db.insert(member).values({
      id: 'member-knowledge-plain-3',
      organizationId: ORG_ID,
      userId: SESSION_USER_ID,
      role: 'member',
      createdAt: new Date(),
    });
    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/organizations/active/knowledge/events/algun-id/parameters',
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { parameterId: 'otro-id' },
    });
    expect(response.statusCode).toBe(401);
    await db.delete(member).where(eq(member.id, 'member-knowledge-plain-3'));
  });
});
