/**
 * POST /api/event-contracts (src/gtm/event-contracts-routes.ts) — única
 * forma real de que un contrato de evento cruzado quede registrado
 * (recordEventContract() no tenía ningún caller antes de esta ruta). Rol
 * approver+ sobre AMBAS propiedades, y los items tienen que pertenecer de
 * verdad a la propiedad que dice el body.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, organization, pendingItems, propertyAccess, session, user } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { listEventContracts } from '../src/gtm/contracts.js';

const SESSION_EMAIL = 'test-event-contracts@ejemplo.com';
const ORG_ID = 'org-event-contracts-test';
const EMITTER_ALIAS = 'emisora-test';
const RECEIVER_ALIAS = 'receptora-test';
let AUTH_HEADERS: { cookie: string };
let SESSION_USER_ID: string;
let emitterItemId: string;
let receiverItemId: string;
let unrelatedItemId: string;

async function insertPendingItem(propertyAlias: string, workspaceId: string): Promise<string> {
  const id = randomUUID();
  await db.insert(pendingItems).values({
    id,
    propertyAlias,
    workspaceId,
    entityType: 'tag',
    entityId: `tag-${id}`,
    entityName: `[Agent] tag ${id}`,
    requestedAt: new Date(),
  });
  return id;
}

beforeAll(async () => {
  const app = buildServer();
  const signUpResponse = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { 'content-type': 'application/json' },
    payload: {
      email: SESSION_EMAIL,
      password: 'contraseña-de-test-123',
      name: 'Test',
      username: `user_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    },
  });
  const setCookie = signUpResponse.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  AUTH_HEADERS = { cookie: cookieHeader!.split(';')[0]! };

  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;

  await db
    .insert(organization)
    .values({ id: ORG_ID, name: 'Org event contracts', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values([
    { alias: EMITTER_ALIAS, accountId: 'a', containerId: 'c1', credentialsRef: 'r', organizationId: ORG_ID },
    { alias: RECEIVER_ALIAS, accountId: 'a', containerId: 'c2', credentialsRef: 'r', organizationId: ORG_ID },
  ]);
  // authorize() ahora exige que ORG_ID sea la organización ACTIVA de la
  // sesión, no solo que exista un property_access con ese organizationId
  // (gap real cerrado en esta auditoría, ver property-access.ts) — sin esto,
  // todos los tests de abajo fallarían con 401 por falta de organización
  // activa, no por lo que realmente están probando.
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));

  emitterItemId = await insertPendingItem(EMITTER_ALIAS, 'ws-1');
  receiverItemId = await insertPendingItem(RECEIVER_ALIAS, 'ws-2');
  unrelatedItemId = await insertPendingItem(RECEIVER_ALIAS, 'ws-2');
});

function payload(overrides: Record<string, unknown> = {}) {
  return {
    eventName: 'recarga_click',
    emitterProperty: EMITTER_ALIAS,
    emitterItemId,
    receiverProperty: RECEIVER_ALIAS,
    receiverItemId,
    parametersSchema: { monto: 'number' },
    mechanism: 'dataLayer',
    ...overrides,
  };
}

describe('POST /api/event-contracts', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: '/api/event-contracts', payload: payload() });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza sin approver+ en la propiedad emisora', async () => {
    await db
      .insert(propertyAccess)
      .values({
        id: randomUUID(),
        propertyAlias: EMITTER_ALIAS,
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'editor',
        createdAt: new Date(),
      });
    await db
      .insert(propertyAccess)
      .values({
        id: randomUUID(),
        propertyAlias: RECEIVER_ALIAS,
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'approver',
        createdAt: new Date(),
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/event-contracts',
      headers: AUTH_HEADERS,
      payload: payload(),
    });

    expect(response.statusCode).toBe(401);

    await db.delete(propertyAccess).where(eq(propertyAccess.propertyAlias, EMITTER_ALIAS));
    await db.delete(propertyAccess).where(eq(propertyAccess.propertyAlias, RECEIVER_ALIAS));
  });

  it('rechaza sin approver+ en la propiedad receptora (aunque sí lo tenga en la emisora)', async () => {
    await db
      .insert(propertyAccess)
      .values({
        id: randomUUID(),
        propertyAlias: EMITTER_ALIAS,
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'approver',
        createdAt: new Date(),
      });
    await db
      .insert(propertyAccess)
      .values({
        id: randomUUID(),
        propertyAlias: RECEIVER_ALIAS,
        organizationId: ORG_ID,
        userId: SESSION_USER_ID,
        role: 'viewer',
        createdAt: new Date(),
      });

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/event-contracts',
      headers: AUTH_HEADERS,
      payload: payload(),
    });

    expect(response.statusCode).toBe(401);

    await db.delete(propertyAccess).where(eq(propertyAccess.propertyAlias, EMITTER_ALIAS));
    await db.delete(propertyAccess).where(eq(propertyAccess.propertyAlias, RECEIVER_ALIAS));
  });

  describe('con approver+ en ambas propiedades', () => {
    beforeAll(async () => {
      await db
        .insert(propertyAccess)
        .values({
          id: randomUUID(),
          propertyAlias: EMITTER_ALIAS,
          organizationId: ORG_ID,
          userId: SESSION_USER_ID,
          role: 'approver',
          createdAt: new Date(),
        });
      await db
        .insert(propertyAccess)
        .values({
          id: randomUUID(),
          propertyAlias: RECEIVER_ALIAS,
          organizationId: ORG_ID,
          userId: SESSION_USER_ID,
          role: 'approver',
          createdAt: new Date(),
        });
    });

    it('rechaza si emitterItemId pertenece a otra propiedad (no a emitterProperty)', async () => {
      const app = buildServer();
      const response = await app.inject({
        method: 'POST',
        url: '/api/event-contracts',
        headers: AUTH_HEADERS,
        payload: payload({ emitterItemId: unrelatedItemId }), // unrelatedItemId es de RECEIVER_ALIAS, no de EMITTER_ALIAS
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it('rechaza si receiverItemId pertenece a otra propiedad (no a receiverProperty)', async () => {
      const app = buildServer();
      const response = await app.inject({
        method: 'POST',
        url: '/api/event-contracts',
        headers: AUTH_HEADERS,
        payload: payload({ receiverItemId: emitterItemId }), // emitterItemId es de EMITTER_ALIAS, no de RECEIVER_ALIAS
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it('rechaza un mechanism inválido con VALIDATION_ERROR', async () => {
      const app = buildServer();
      const response = await app.inject({
        method: 'POST',
        url: '/api/event-contracts',
        headers: AUTH_HEADERS,
        payload: payload({ mechanism: 'websocket' }),
      });
      expect(response.statusCode).toBe(400);
    });

    it('camino feliz: crea el contrato y queda recuperable vía listEventContracts para ambas propiedades', async () => {
      const app = buildServer();
      const response = await app.inject({
        method: 'POST',
        url: '/api/event-contracts',
        headers: AUTH_HEADERS,
        payload: payload(),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: expect.any(String) });

      const emitterContracts = await listEventContracts(EMITTER_ALIAS);
      const receiverContracts = await listEventContracts(RECEIVER_ALIAS);
      expect(emitterContracts.some((c) => c.eventName === 'recarga_click')).toBe(true);
      expect(receiverContracts.some((c) => c.eventName === 'recarga_click')).toBe(true);
    });
  });
});
