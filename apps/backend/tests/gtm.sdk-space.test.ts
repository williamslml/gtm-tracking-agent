/**
 * El SDK lo sirve cada espacio desde su propio Worker: origen validado (gtm/sdk-origin.ts), atestación firmada por el
 * proceso principal (lib/desktop-token.ts) y la ruta que asocia la propiedad (gtm/sdk-space-routes.ts).
 */
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { gtmProperties, propertyAccess } from '../src/db/schema.js';
import { resetDesktopKeyCache, verifySpaceAttestation } from '../src/lib/desktop-token.js';
import { assertSdkUrlAllowed, normalizeSpaceOrigin, parseSpaceOrigin, sdkOriginOf, trackingSdkUrlFor } from '../src/gtm/sdk-origin.js';
import { buildTrackingSdkHeadSnippet, buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { buildServer } from '../src/server.js';

type Crypto = {
  signSessionToken: (key: KeyObject, account: { email: string; displayName: string | null }, now?: number) => string;
  signSpaceAttestation: (key: KeyObject, account: { email: string }, origin: string, now?: number) => string;
};
const { signSessionToken, signSpaceAttestation } = createRequire(import.meta.url)('../../desktop/src/identity-crypto.cjs') as Crypto;

const local = generateKeyPairSync('ed25519');
const attacker = generateKeyPairSync('ed25519');
const SPACE = 'https://gtm-agent-equipo-1a2b3c4d.cuenta.workers.dev';
const EMAIL = 'sdk-espacio@ejemplo.com';
const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-sdk-space-'));
  await mkdir(path.join(directory, 'identity'));
  await writeFile(path.join(directory, 'identity', 'session-public.jwk'), JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: local.publicKey.export({ format: 'jwk' }).x }));
});
beforeEach(() => {
  resetDesktopKeyCache();
  vi.stubEnv('GTM_AGENT_DESKTOP_AUTH', 'enabled');
  vi.stubEnv('GTM_AGENT_DATA_DIR', directory);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rm(directory, { recursive: true, force: true }));

describe('origen del espacio', () => {
  it('acepta solo https://<nombre>.workers.dev sin puerto, ruta, consulta ni credenciales', () => {
    expect(parseSpaceOrigin(SPACE)).toBe(SPACE);
    expect(parseSpaceOrigin('https://GTM-AGENT-EQUIPO.cuenta.workers.dev')).toBe('https://gtm-agent-equipo.cuenta.workers.dev');
    for (const bad of [
      'http://x.cuenta.workers.dev', 'https://x.cuenta.workers.dev:8443', 'https://x.cuenta.workers.dev/sdk', 'https://x.cuenta.workers.dev/?a=1',
      'https://u:p@x.cuenta.workers.dev', 'https://evil.example', 'https://workers.dev.evil.example', 'https://x.cuenta.workers.dev#a',
      'javascript:alert(1)', '', null, 42, 'https://x.cuenta.workers.dev"><script>',
    ]) {
      expect(parseSpaceOrigin(bad as never), String(bad)).toBeNull();
    }
    expect(() => normalizeSpaceOrigin('https://evil.example')).toThrow(/no es válida/);
  });

  it('la URL del SDK de una propiedad sale de su espacio; sin espacio no hay URL', () => {
    expect(trackingSdkUrlFor({ sdkOrigin: SPACE })).toBe(`${SPACE}/sdk/v1/tracking-sdk.js`);
    expect(trackingSdkUrlFor({ sdkOrigin: null })).toBeUndefined();
    // Un valor ya guardado que no es de un Worker no se usa nunca.
    expect(trackingSdkUrlFor({ sdkOrigin: 'https://evil.example' })).toBeUndefined();
  });

  it('el tag y el snippet cargan el SDK del espacio y precargan su host; nada cambia de contenido salvo la URL', () => {
    const url = trackingSdkUrlFor({ sdkOrigin: SPACE })!;
    expect(buildTrackingSdkTagHtml(url)).toContain(`e.src="${SPACE}/sdk/v1/tracking-sdk.js"`);
    const snippet = buildTrackingSdkHeadSnippet(url);
    expect(snippet).toContain(`<link rel="preconnect" href="${SPACE}" crossorigin>`);
    expect(sdkOriginOf(url)).toBe(SPACE);
    const other = trackingSdkUrlFor({ sdkOrigin: 'https://otro.cuenta.workers.dev' })!;
    expect(buildTrackingSdkTagHtml(other).replace('otro.cuenta', 'gtm-agent-equipo-1a2b3c4d.cuenta')).toBe(buildTrackingSdkTagHtml(url));
  });

  it('la última barrera rechaza cualquier URL que no sea la del espacio de la propiedad', () => {
    const property = { sdkOrigin: SPACE };
    expect(() => assertSdkUrlAllowed(`${SPACE}/sdk/v1/tracking-sdk.js`, property)).not.toThrow();
    for (const bad of ['https://evil.example/sdk/v1/tracking-sdk.js', `${SPACE}/otra.js`, `${SPACE}/sdk/v1/tracking-sdk.js?x=1`, 'https://otro.cuenta.workers.dev/sdk/v1/tracking-sdk.js']) {
      expect(() => assertSdkUrlAllowed(bad, property)).toThrow();
    }
  });
});

describe('atestación del espacio', () => {
  it('la que firma el proceso principal se verifica y trae el origen del espacio', async () => {
    const token = signSpaceAttestation(local.privateKey, { email: EMAIL }, SPACE);
    await expect(verifySpaceAttestation(token)).resolves.toEqual({ email: EMAIL, spaceOrigin: SPACE });
  });

  it('no sirve como token de sesión, ni la sesión como atestación', async () => {
    const attestation = signSpaceAttestation(local.privateKey, { email: EMAIL }, SPACE);
    const session = signSessionToken(local.privateKey, { email: EMAIL, displayName: null });
    await expect(verifySpaceAttestation(session)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/desktop/session', headers: { authorization: `Bearer ${attestation}` } });
    expect(response.statusCode).toBe(401);
  });

  it('rechaza firma de otra llave, vencida, y un origen que no es de un Worker', async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(verifySpaceAttestation(signSpaceAttestation(attacker.privateKey, { email: EMAIL }, SPACE))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(verifySpaceAttestation(signSpaceAttestation(local.privateKey, { email: EMAIL }, SPACE, now - 3600))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    // Una firma válida con `spc` ajeno (no pasa por el firmante real de la app).
    const forge = (spc: string) => {
      const body = `${encode({ alg: 'EdDSA', typ: 'gtm-agent-space+jwt' })}.${encode({ iss: 'gtm-agent-desktop', sub: sha256Hex(EMAIL), email: EMAIL, spc, iat: now, exp: now + 600 })}`;
      return `${body}.${sign(null, Buffer.from(body), local.privateKey).toString('base64url')}`;
    };
    await expect(verifySpaceAttestation(forge(SPACE))).resolves.toMatchObject({ spaceOrigin: SPACE });
    for (const spc of ['https://evil.example', `${SPACE}/x`, 'http://a.cuenta.workers.dev']) {
      await expect(verifySpaceAttestation(forge(spc)), spc).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
  });
});

describe('PUT /api/properties/:alias/sdk-space', () => {
  async function setup(role: 'viewer' | 'editor' | 'approver' | 'admin', email = EMAIL) {
    const session = signSessionToken(local.privateKey, { email, displayName: null });
    const headers = { authorization: `Bearer ${session}` };
    const app = buildServer();
    const { userId, activeOrganizationId } = (await app.inject({ method: 'GET', url: '/api/desktop/session', headers })).json();
    const alias = `sdk-${randomUUID().slice(0, 8)}`;
    await db.insert(gtmProperties).values({ alias, accountId: 'a', containerId: alias, credentialsRef: 'ref', organizationId: activeOrganizationId });
    await db.insert(propertyAccess).values({ id: randomUUID(), propertyAlias: alias, organizationId: activeOrganizationId, userId, role, createdAt: new Date() });
    return { app, headers, alias };
  }
  const origin = async (alias: string) => (await db.select().from(gtmProperties).where(eq(gtmProperties.alias, alias)))[0]!.sdkOrigin;
  const put = (ctx: { app: ReturnType<typeof buildServer>; alias: string }, headers: Record<string, string>) =>
    ctx.app.inject({ method: 'PUT', url: `/api/properties/${ctx.alias}/sdk-space`, headers });

  it('asocia el espacio atestiguado a la propiedad', async () => {
    const ctx = await setup('admin');
    const attestation = signSpaceAttestation(local.privateKey, { email: EMAIL }, SPACE);
    const response = await put(ctx, { ...ctx.headers, 'x-gtm-agent-space-attestation': attestation });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ sdkOrigin: SPACE, changed: true });
    expect(await origin(ctx.alias)).toBe(SPACE);
    const again = await put(ctx, { ...ctx.headers, 'x-gtm-agent-space-attestation': attestation });
    expect(again.json()).toEqual({ sdkOrigin: SPACE, changed: false });
  });

  it('exige rol admin de la propiedad', async () => {
    const ctx = await setup('approver', 'aprobador-sdk@ejemplo.com');
    const attestation = signSpaceAttestation(local.privateKey, { email: 'aprobador-sdk@ejemplo.com' }, SPACE);
    const response = await put(ctx, { ...ctx.headers, 'x-gtm-agent-space-attestation': attestation });
    expect(response.statusCode).toBe(401);
    expect(await origin(ctx.alias)).toBeNull();
  });

  it('sin atestación, con una de otra persona, de otra llave o inválida no cambia nada', async () => {
    const ctx = await setup('admin', 'admin-sdk@ejemplo.com');
    const mine = (key: KeyObject, email = 'admin-sdk@ejemplo.com') => signSpaceAttestation(key, { email }, SPACE);
    const cases: Array<Record<string, string>> = [
      {},
      { 'x-gtm-agent-space-attestation': mine(local.privateKey, 'otra-persona@ejemplo.com') },
      { 'x-gtm-agent-space-attestation': mine(attacker.privateKey) },
      { 'x-gtm-agent-space-attestation': 'no-es-un-token' },
    ];
    for (const extra of cases) {
      const response = await put(ctx, { ...ctx.headers, ...extra });
      expect(response.statusCode, JSON.stringify(Object.keys(extra))).toBeGreaterThanOrEqual(400);
    }
    expect(await origin(ctx.alias)).toBeNull();
  });

  it('un origen enviado por el cuerpo o por un parámetro se ignora', async () => {
    const ctx = await setup('admin', 'cuerpo-sdk@ejemplo.com');
    const response = await ctx.app.inject({
      method: 'PUT', url: `/api/properties/${ctx.alias}/sdk-space?sdkOrigin=https://evil.workers.dev`, headers: ctx.headers,
    });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(await origin(ctx.alias)).toBeNull();
  });
});
