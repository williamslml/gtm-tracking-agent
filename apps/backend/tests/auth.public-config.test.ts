/**
 * GET /api/config/auth-providers — la pantalla de login la usa para decidir
 * si muestra "Continuar con Google" (ver ui/components/login-panel.tsx).
 * Tiene que responder SIN sesión (se llama antes de loguearse) y reflejar
 * si GOOGLE_OAUTH_CLIENT_ID/SECRET están configuradas — ver
 * src/auth/public-config-routes.ts. Prueba solo esa ruta con un Fastify
 * mínimo (no buildServer() completo) — no hay necesidad de levantar Better
 * Auth/DB para esto, y evita el costo/fragilidad de reimportar toda la app
 * bajo vi.resetModules() para probar los dos estados del flag.
 */
import { describe, it, expect, afterEach } from 'vitest';
import Fastify from 'fastify';
import { registerPublicConfigRoutes } from '../src/auth/public-config-routes.js';

describe('GET /api/config/auth-providers', () => {
  afterEach(() => {
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    delete process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_SECRET;
  });

  it('responde 200 sin sesión, con google: false cuando falta alguna de las dos variables', async () => {
    const app = Fastify();
    registerPublicConfigRoutes(app);

    const response = await app.inject({ method: 'GET', url: '/api/config/auth-providers' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ google: false, googleOrgAdmin: false });
  });

  it('google: true solo cuando GOOGLE_OAUTH_CLIENT_ID y GOOGLE_OAUTH_CLIENT_SECRET están las dos configuradas', async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
    const app = Fastify();
    registerPublicConfigRoutes(app);

    const response = await app.inject({ method: 'GET', url: '/api/config/auth-providers' });

    expect(response.json()).toEqual({ google: true, googleOrgAdmin: false });
  });

  it('google: false si solo una de las dos variables está configurada', async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
    const app = Fastify();
    registerPublicConfigRoutes(app);

    const response = await app.inject({ method: 'GET', url: '/api/config/auth-providers' });

    expect(response.json()).toEqual({ google: false, googleOrgAdmin: false });
  });

  it('googleOrgAdmin: true solo cuando las 2 variables del Client dedicado están configuradas, independiente de google', async () => {
    process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_ID = 'test-org-admin-client-id';
    process.env.GOOGLE_ORG_ADMIN_OAUTH_CLIENT_SECRET = 'test-org-admin-client-secret';
    const app = Fastify();
    registerPublicConfigRoutes(app);

    const response = await app.inject({ method: 'GET', url: '/api/config/auth-providers' });

    expect(response.json()).toEqual({ google: false, googleOrgAdmin: true });
  });
});
