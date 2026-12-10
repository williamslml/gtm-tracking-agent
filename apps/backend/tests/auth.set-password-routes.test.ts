/**
 * POST /api/auth-extra/set-password (src/auth/set-password-routes.ts) —
 * completar perfil tras el primer login por Google (ver
 * apps/frontend/app/complete-profile). Invoca el endpoint real
 * `auth.api.setPassword` (marcado `serverOnly` en better-auth, nunca
 * expuesto en `/api/auth/*`), así que se prueba contra un servidor real, no
 * mockeado.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { account, user } from '../src/db/schema.js';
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

describe('POST /api/auth-extra/set-password', () => {
  it('rechaza sin sesión', async () => {
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/set-password',
      headers: { 'content-type': 'application/json' },
      payload: { newPassword: 'una-contraseña-nueva-123' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('rechaza una contraseña más corta que el mínimo (8)', async () => {
    const cookie = await signUpAndGetCookie(`set-pw-corta-${Math.random()}@ejemplo.com`);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/set-password',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { newPassword: 'corta' },
    });

    expect(response.statusCode).toBe(400);
  });

  it('rechaza si la sesión ya tiene una contraseña seteada (better-auth: PASSWORD_ALREADY_SET)', async () => {
    const cookie = await signUpAndGetCookie(`set-pw-ya-tiene-${Math.random()}@ejemplo.com`);
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/set-password',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { newPassword: 'otra-contraseña-123' },
    });

    expect(response.statusCode).toBe(400);
  });

  it('setea la contraseña de una cuenta sin ninguna todavía (ej. login por Google que nunca completó el perfil)', async () => {
    const email = `set-pw-google-${Math.random()}@ejemplo.com`;
    const cookie = await signUpAndGetCookie(email);
    // Simula una cuenta "solo Google" — sin fila de credential (password),
    // el escenario real que esta ruta existe para resolver.
    const [sessionUser] = await db.select().from(user).where(eq(user.email, email));
    await db.delete(account).where(eq(account.userId, sessionUser!.id));

    const app = buildServer();
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth-extra/set-password',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { newPassword: 'una-contraseña-nueva-123' },
    });

    expect(response.statusCode).toBe(200);

    // La nueva sesión con esa contraseña tiene que funcionar de verdad.
    const signInResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { 'content-type': 'application/json' },
      payload: { email, password: 'una-contraseña-nueva-123' },
    });
    expect(signInResponse.statusCode).toBe(200);
  });
});
