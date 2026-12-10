/**
 * Escritorio: Tag Manager se usa con la conexión de Stape de la persona, sin
 * cuentas de servicio. Stape y la instalación del SDK están simulados.
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

const mocks = vi.hoisted(() => ({ callStape: vi.fn(), installSdk: vi.fn() }));
vi.mock('../src/stape/gateway.js', async (original) => ({
  ...(await original<typeof import('../src/stape/gateway.js')>()),
  callStape: mocks.callStape,
}));
vi.mock('../src/gtm/sdk-install-and-publish.js', async (original) => ({
  ...(await original<typeof import('../src/gtm/sdk-install-and-publish.js')>()),
  installAndPublishTrackingSdk: mocks.installSdk,
}));

import { db } from '../src/db/client.js';
import { gtmProperties } from '../src/db/schema.js';
import { resolveAgentCredential, resolvePublishCredential } from '../src/gtm/credentials.js';
import { resetDesktopKeyCache } from '../src/lib/desktop-token.js';
import { buildServer } from '../src/server.js';
import { desktopUserId } from '../src/stape/desktop-user.js';

const { signSessionToken } = createRequire(import.meta.url)('../../desktop/src/identity-crypto.cjs') as {
  signSessionToken: (key: KeyObject, account: { email: string; displayName: string | null }) => string;
};
const local = generateKeyPairSync('ed25519');

function bearer(email: string) {
  return { authorization: `Bearer ${signSessionToken(local.privateKey, { email, displayName: null })}` };
}

const CONTAINER = { accountId: '10', containerId: '1', publicId: 'GTM-PRUEBA', name: 'Pruebas', usageContext: ['web'] };
const setup = (email: string, body: Record<string, unknown> = {}) =>
  buildServer().inject({
    method: 'POST',
    url: '/api/gtm-onboarding/setup',
    headers: bearer(email),
    payload: { alias: 'sitio-escritorio', accountId: '10', containerId: '1', baseUrl: 'https://ejemplo.com', ...body },
  });
const post = (email: string, url: string) => buildServer().inject({ method: 'POST', url, headers: bearer(email) });
const stored = async () => (await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'sitio-escritorio')))[0];

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-escritorio-'));
  await mkdir(path.join(directory, 'identity'));
  await writeFile(
    path.join(directory, 'identity', 'session-public.jwk'),
    JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: local.publicKey.export({ format: 'jwk' }).x })
  );
});
beforeEach(() => {
  resetDesktopKeyCache();
  vi.stubEnv('GTM_AGENT_DESKTOP_AUTH', 'enabled');
  vi.stubEnv('GTM_AGENT_DATA_DIR', directory);
  mocks.callStape.mockReset().mockImplementation(async (_path, _user, _server, tool) => {
    if (tool === 'gtm_container') return { data: [CONTAINER], pagination: { hasNextPage: false } };
    return { account: [{ accountId: '10', name: 'Cuenta' }], pagination: { hasNextPage: false } };
  });
  mocks.installSdk.mockReset().mockResolvedValue({ status: 'installed' });
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('Tag Manager en escritorio', () => {
  it('agrega el contenedor con la conexión de la persona, sin cuentas de servicio', async () => {
    const response = await setup('duena@ejemplo.com');
    expect(response.statusCode, response.body).toBe(200);
    expect(await stored()).toMatchObject({ credentialsRef: 'stape', containerPublicId: 'GTM-PRUEBA' });

    const userId = desktopUserId();
    expect(await resolveAgentCredential('sitio-escritorio')).toEqual({ source: 'stape', userId });
    expect(await resolvePublishCredential('sitio-escritorio')).toEqual({ source: 'stape', userId });
    // El alta solo lee: otorgar permisos o publicar no pasa por aquí.
    for (const [path_, , , , args] of mocks.callStape.mock.calls) {
      expect(path_).toBe('agent');
      expect((args as { action?: string }).action).toBe('list');
    }
    await vi.waitFor(() =>
      expect(mocks.installSdk).toHaveBeenCalledWith('sitio-escritorio', { source: 'stape', userId }, 'duena@ejemplo.com')
    );
  });

  it('desconecta sin avisos de permisos y vuelve a conectar si la cuenta ve el contenedor', async () => {
    const disconnected = await post('duena@ejemplo.com', '/api/properties/sitio-escritorio/disconnect');
    expect(disconnected.statusCode, disconnected.body).toBe(200);
    expect(disconnected.json().revokeFailures).toEqual([]);

    const reconnected = await post('duena@ejemplo.com', '/api/properties/sitio-escritorio/reconnect');
    expect(reconnected.statusCode, reconnected.body).toBe(200);
    expect((await stored())?.disconnectedAt).toBeNull();
  });

  it('no permite que otra organización se quede con una propiedad desconectada', async () => {
    await post('duena@ejemplo.com', '/api/properties/sitio-escritorio/disconnect');
    const before = await stored();
    const response = await setup('otra@ejemplo.com');
    expect(response.statusCode).toBe(400);
    expect((await stored())?.organizationId).toBe(before?.organizationId);
  });

  it('rechaza un contenedor que la cuenta de Google no ve', async () => {
    const response = await setup('duena@ejemplo.com', { alias: 'ajeno', containerId: '999' });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(await db.select().from(gtmProperties).where(eq(gtmProperties.alias, 'ajeno'))).toHaveLength(0);
    expect(mocks.installSdk).not.toHaveBeenCalled();
  });

  it('fuera de escritorio sigue usando las cuentas de servicio', async () => {
    vi.stubEnv('GTM_AGENT_DESKTOP_AUTH', '');
    expect(await resolveAgentCredential('sitio-escritorio')).toEqual({ source: 'service_account' });
    expect(await resolvePublishCredential('sitio-escritorio')).toEqual({ source: 'service_account' });
  });
});
