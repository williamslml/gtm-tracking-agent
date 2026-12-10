/**
 * Gate de sesión real — ver src/lib/session-auth.ts. Recorre el registro por
 * email+contraseña de punta a punta contra el servidor real (buildServer(),
 * /api/auth/*, ver src/auth/routes.ts) para no asumir que el montaje sobre
 * Fastify (toNodeHandler + el content type parser propio) funciona sin
 * probarlo — es la parte más frágil de esta pieza. El magic link ya no es un
 * método de login (ver ARCHITECTURE.md) — el registro real es
 * email+contraseña+nombre de usuario único.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { buildServer } from '../src/server.js';
import { requireSession } from '../src/lib/session-auth.js';

async function signUpAndGetSessionCookie(email: string): Promise<string> {
  const app = buildServer();

  const signUpResponse = await app.inject({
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
  expect(signUpResponse.statusCode).toBe(200);

  const setCookie = signUpResponse.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  expect(cookieHeader).toBeTruthy();
  return cookieHeader!.split(';')[0]!;
}

function fakeRequest(cookie?: string): FastifyRequest {
  return { headers: { cookie } } as unknown as FastifyRequest;
}

describe('registro por email+contraseña + requireSession', () => {
  beforeEach(() => {});

  it('crea una sesión real y requireSession la resuelve con el usuario correcto', async () => {
    const cookie = await signUpAndGetSessionCookie('nueva@ejemplo.com');

    const session = await requireSession(fakeRequest(cookie));

    expect(session.email).toBe('nueva@ejemplo.com');
    expect(session.userId).toBeTruthy();
    expect(session.activeOrganizationId).toBeNull();
  });

  it('rechaza sin cookie de sesión', async () => {
    await expect(requireSession(fakeRequest())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('rechaza una cookie inválida', async () => {
    await expect(requireSession(fakeRequest('better-auth.session_token=lo-que-sea'))).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});
