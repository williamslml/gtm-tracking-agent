/**
 * GET/POST /api/element-picks/:id (src/browser/element-pick-routes.ts) —
 * selección visual asistida. GET exige sesión + viewer+ (el polling del
 * propio frontend); POST es deliberadamente SIN sesión (la ruta pública del
 * frontend, app/api/element-picks/[id]/route.ts, reenvía acá server-to-server
 * sin cookie — ver el comentario del gate en server.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

/** El link del pick ahora va firmado (ver browser/qa-links.ts). */
beforeEach(() => {
  process.env.QA_LINK_SECRET = 'secreto-de-test-para-hmac';
});
import { eq } from 'drizzle-orm';

vi.mock('../src/config/app.js', () => ({ APP_PUBLIC_URL: 'https://app.ejemplo.com', APP_NAME: 'GTM Tracking Agent' }));

const { db } = await import('../src/db/client.js');
const { gtmProperties, organization, propertyAccess, session, user } = await import('../src/db/schema.js');
const { buildServer } = await import('../src/server.js');
const { createElementPick } = await import('../src/browser/element-picks.js');

const SESSION_EMAIL = 'test-element-picks@ejemplo.com';
const ORG_ID = 'org-element-picks-test';
const ALIAS = 'propiedad-element-picks-test';
let AUTH_HEADERS: { cookie: string };
let SESSION_USER_ID: string;

let ipCounter = 0;
/** IP única por test — checkRateLimit es un Map en memoria compartido entre tests del mismo proceso. */
function uniqueIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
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

  await db.insert(organization).values({ id: ORG_ID, name: 'Org element picks', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: ALIAS,
    accountId: 'a',
    containerId: 'c',
    credentialsRef: 'r',
    organizationId: ORG_ID,
    baseUrl: 'https://ejemplo.com',
  });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
  await db.insert(propertyAccess).values({
    id: randomUUID(),
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    userId: SESSION_USER_ID,
    role: 'viewer',
    createdAt: new Date(),
  });
});

async function newPick() {
  return createElementPick({
    propertyAlias: ALIAS,
    baseUrl: 'https://ejemplo.com',
    triggerType: 'click',
    purpose: 'discover',
    requestedBy: SESSION_USER_ID,
  });
}

describe('GET /api/element-picks/:id', () => {
  it('rechaza sin sesión', async () => {
    const { id } = await newPick();
    const app = buildServer();

    const response = await app.inject({ method: 'GET', url: `/api/element-picks/${id}` });

    expect(response.statusCode).toBe(401);
  });

  it('viewer+ ve el estado pendiente y, tras resolverse, el resultado', async () => {
    const { id } = await newPick();
    const app = buildServer();

    const before = await app.inject({ method: 'GET', url: `/api/element-picks/${id}`, headers: AUTH_HEADERS });
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual({ status: 'pending', result: null });

    await app.inject({
      method: 'POST',
      url: `/api/element-picks/${id}`,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() },
      payload: { result: { section: { tagName: 'header' } } },
    });

    const after = await app.inject({ method: 'GET', url: `/api/element-picks/${id}`, headers: AUTH_HEADERS });
    expect(after.json()).toEqual({ status: 'fulfilled', result: { section: { tagName: 'header' } } });
  });

  it('devuelve 400 (desconocida) para un id que no existe', async () => {
    const app = buildServer();

    const response = await app.inject({
      method: 'GET',
      url: '/api/element-picks/no-existe',
      headers: AUTH_HEADERS,
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('POST /api/element-picks/:id', () => {
  it('funciona SIN ningún header de sesión — es la ruta que llama el sitio del cliente', async () => {
    const { id } = await newPick();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: `/api/element-picks/${id}`,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() },
      payload: { result: { section: { tagName: 'header' } } },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ recorded: true });
  });

  it('rechaza un segundo envío sobre el mismo id — de un solo uso', async () => {
    const { id } = await newPick();
    const app = buildServer();
    const headers = { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() };

    await app.inject({ method: 'POST', url: `/api/element-picks/${id}`, headers, payload: { result: { ok: true } } });
    const second = await app.inject({
      method: 'POST',
      url: `/api/element-picks/${id}`,
      headers,
      payload: { result: { ok: true } },
    });

    expect(second.statusCode).toBe(400);
    expect(second.json().message).toContain('ya no está disponible');
  });

  it('rechaza un id desconocido', async () => {
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/element-picks/no-existe',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() },
      payload: { result: { ok: true } },
    });

    expect(response.statusCode).toBe(400);
  });

  it('acepta screenshot junto a result, pero el GET nunca lo devuelve (nunca debe llegar al mensaje oculto del chat)', async () => {
    const { id } = await newPick();
    const app = buildServer();

    const post = await app.inject({
      method: 'POST',
      url: `/api/element-picks/${id}`,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() },
      payload: { result: { section: { tagName: 'header' } }, screenshot: 'aW1hZ2Vu' },
    });
    expect(post.statusCode).toBe(200);

    const after = await app.inject({ method: 'GET', url: `/api/element-picks/${id}`, headers: AUTH_HEADERS });
    expect(after.json()).toEqual({ status: 'fulfilled', result: { section: { tagName: 'header' } } });
    expect(JSON.stringify(after.json())).not.toContain('aW1hZ2Vu');
  });

  it('rechaza un body con claves extra fuera de "result"/"screenshot" (schema .strict())', async () => {
    const { id } = await newPick();
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: `/api/element-picks/${id}`,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': uniqueIp() },
      payload: { result: { ok: true }, extra: 'no debería aceptarse' },
    });

    expect(response.statusCode).toBe(400);
  });
});
