import { describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.js';

describe('rutas de Google', () => {
  it('exigen sesión para consultar, conectar, sincronizar y desconectar', async () => {
    const app = buildServer();
    for (const [method, url] of [
      ['GET', '/api/google/status'],
      ['POST', '/api/google/connect'],
      ['POST', '/api/google/sync'],
      ['DELETE', '/api/google/connection?server=gtm'],
    ] as const) {
      const response = await app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
    await app.close();
  });

  it('el retorno de la autorización no pide sesión pero rechaza un state desconocido', async () => {
    const app = buildServer();
    const unknown = await app.inject({ method: 'GET', url: '/api/google/callback?state=inventado&code=abc' });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.headers['content-security-policy']).toBe("default-src 'none'");
    expect(unknown.body).toContain('La autorización venció');

    const withoutCode = await app.inject({ method: 'GET', url: '/api/google/callback?state=x&error=access_denied' });
    expect(withoutCode.statusCode).toBe(400);
    expect(withoutCode.body).not.toContain('access_denied');
    await app.close();
  });
});
