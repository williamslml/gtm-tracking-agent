/**
 * Enlaces de QA manual y selección visual en escritorio (ARCHITECTURE.md 7.9 y 7.10): el backend firma con una clave
 * Ed25519 propia del equipo (`browser/qa-signing-key.ts`) y el Worker del espacio verifica y recibe la selección
 * (`browser/qa-space.ts`). Fuera de escritorio todo sigue con HMAC y `QA_LINK_SECRET`.
 */
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/app.js', () => ({ APP_PUBLIC_URL: undefined, APP_NAME: 'GTM Tracking Agent' }));

const { db } = await import('../src/db/client.js');
const { gtmProperties, organization } = await import('../src/db/schema.js');
const { getQaSigningKey, resetQaSigningKeyCache, signWithQaKey, verifyWithQaKey, QA_SIGNING_KEY_FILE } = await import(
  '../src/browser/qa-signing-key.js'
);
const { buildManualQaLink, canonicalize, verifySignedPayload } = await import('../src/browser/qa-links.js');
const { createElementPick, getElementPick, syncElementPickFromSpace } = await import('../src/browser/element-picks.js');
const { fetchSpacePick, QA_KEY_HEADER, QA_SIGNATURE_HEADER, QA_TIMESTAMP_HEADER } = await import('../src/browser/qa-space.js');

const SPACE = 'https://gtm-agent-demo-1a2b3c4d.cuenta.workers.dev';
const ORG_ID = 'org-qa-desktop-test';
const WITH_SPACE = 'propiedad-qa-con-espacio';
const WITHOUT_SPACE = 'propiedad-qa-sin-espacio';

let dataDir: string;
const previous = { dir: process.env.GTM_AGENT_DATA_DIR, desktop: process.env.GTM_AGENT_DESKTOP_AUTH, secret: process.env.QA_LINK_SECRET };

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org QA escritorio', slug: ORG_ID, createdAt: new Date() });
  for (const [alias, sdkOrigin] of [[WITH_SPACE, SPACE], [WITHOUT_SPACE, null]] as const) {
    await db.insert(gtmProperties).values({
      alias, accountId: 'a', containerId: alias, credentialsRef: 'r', organizationId: ORG_ID, baseUrl: 'https://ejemplo.com', sdkOrigin,
    });
  }
});

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'gtm-agent-qa-key-test-'));
  process.env.GTM_AGENT_DATA_DIR = dataDir;
  process.env.GTM_AGENT_DESKTOP_AUTH = 'enabled';
  delete process.env.QA_LINK_SECRET;
  resetQaSigningKeyCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetQaSigningKeyCache();
  rmSync(dataDir, { recursive: true, force: true });
});

afterAll(() => {
  for (const [name, value] of [['GTM_AGENT_DATA_DIR', previous.dir], ['GTM_AGENT_DESKTOP_AUTH', previous.desktop], ['QA_LINK_SECRET', previous.secret]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const decode = (link: string, param: string) =>
  JSON.parse(Buffer.from(new URL(link).searchParams.get(param)!, 'base64url').toString('utf8')) as {
    p: Record<string, unknown>; s: string; k?: string; submitUrl?: string;
  };

/** Verificación igual a la del Worker: clave pública cruda + texto canónico. */
function verifiesWithPublicKey(publicKey: string, message: string, signature: string): boolean {
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
  return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(signature, 'base64url'));
}

describe('clave de firma de QA', () => {
  it('se crea una vez en la carpeta de datos y se reutiliza', () => {
    const first = getQaSigningKey();
    expect(first.keyId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const file = path.join(dataDir, QA_SIGNING_KEY_FILE);
    const pem = readFileSync(file, 'utf8');
    expect(pem).toContain('PRIVATE KEY');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);

    resetQaSigningKeyCache();
    expect(getQaSigningKey().keyId).toBe(first.keyId);
    expect(readFileSync(file, 'utf8')).toBe(pem);
    // La clave expuesta nunca incluye la privada en texto.
    expect(JSON.stringify({ keyId: first.keyId, publicKey: first.publicKey })).not.toContain('PRIVATE');
  });

  it('firma y verifica, y rechaza firmas ajenas', () => {
    const signature = signWithQaKey('mensaje');
    expect(verifyWithQaKey('mensaje', signature)).toBe(true);
    expect(verifyWithQaKey('otro', signature)).toBe(false);
    expect(verifyWithQaKey('mensaje', 'corta')).toBe(false);
    expect(verifiesWithPublicKey(getQaSigningKey().publicKey, 'mensaje', signature)).toBe(true);
  });
});

describe('GET /api/qa/signing-key', () => {
  it('exige sesión y nunca expone la clave sin ella', async () => {
    const { buildServer } = await import('../src/server.js');
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/api/qa/signing-key' });
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain(getQaSigningKey().publicKey);
    await app.close();
  });
});

describe('enlace de QA manual en escritorio', () => {
  it('firma con Ed25519, sin QA_LINK_SECRET, y lleva el id de la clave', () => {
    const { link } = buildManualQaLink({ baseUrl: 'https://ejemplo.com/', expectedEvent: 'Click Hero', eventConfig: { id: 'e' } });
    const envelope = decode(link, 'tracker_qa');
    const { keyId, publicKey } = getQaSigningKey();
    expect(envelope.k).toBe(keyId);
    expect(envelope.s).toHaveLength(86);
    expect(verifiesWithPublicKey(publicKey, canonicalize(envelope.p), envelope.s)).toBe(true);
    expect(verifySignedPayload(envelope.p, envelope.s)).toBe(true);
    expect(verifySignedPayload({ ...envelope.p, expectedEvent: 'Otro' }, envelope.s)).toBe(false);
  });

  it('fuera de escritorio sigue con HMAC y QA_LINK_SECRET', () => {
    delete process.env.GTM_AGENT_DESKTOP_AUTH;
    expect(() => buildManualQaLink({ baseUrl: 'https://ejemplo.com/', expectedEvent: 'X', eventConfig: {} })).toThrow(/QA_LINK_SECRET/);
    process.env.QA_LINK_SECRET = 'secreto-de-test-para-hmac';
    const envelope = decode(buildManualQaLink({ baseUrl: 'https://ejemplo.com/', expectedEvent: 'X', eventConfig: {} }).link, 'tracker_qa');
    expect(envelope.k).toBeUndefined();
    expect(envelope.s).toHaveLength(43);
    expect(verifySignedPayload(envelope.p, envelope.s)).toBe(true);
    expect(readdirSync(dataDir)).toEqual([]);
  });
});

const pickInput = (propertyAlias: string) => ({
  propertyAlias, baseUrl: 'https://ejemplo.com/', triggerType: 'click' as const, purpose: 'discover' as const, requestedBy: 'user-1',
});

describe('selección visual en escritorio', () => {
  it('se crea sin APP_PUBLIC_URL cuando la propiedad tiene espacio', async () => {
    const { id, link } = await createElementPick(pickInput(WITH_SPACE));
    const envelope = decode(link, 'tracker_pick');
    expect(envelope.p).toMatchObject({ id, triggerType: 'click', purpose: 'discover' });
    expect(envelope.p.submitUrl).toBeUndefined();
    expect(envelope.k).toBe(getQaSigningKey().keyId);
    expect((await getElementPick(id)).status).toBe('pending');
  });

  it('sin espacio asociado explica qué hacer', async () => {
    await expect(createElementPick(pickInput(WITHOUT_SPACE))).rejects.toMatchObject({
      code: 'CONFIG_ERROR', message: expect.stringMatching(/asociada al SDK de un espacio/),
    });
  });

  it('consulta el Worker firmado y consume la selección cuando llegó', async () => {
    const { id } = await createElementPick(pickInput(WITH_SPACE));
    const calls: Array<{ url: string; headers: Record<string, string>; redirect?: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string>, redirect: init.redirect });
      const body = calls.length === 1
        ? { status: 'pending', result: null, screenshot: null }
        : { status: 'fulfilled', result: { selector: '#go' }, screenshot: 'aGVsbG8=' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    expect((await syncElementPickFromSpace(await getElementPick(id))).status).toBe('pending');
    const done = await syncElementPickFromSpace(await getElementPick(id));
    expect(done).toMatchObject({ status: 'fulfilled', result: { selector: '#go' }, screenshot: 'aGVsbG8=' });

    expect(calls[0]!.url).toBe(`${SPACE}/qa/picks/${id}`);
    expect(calls[0]!.redirect).toBe('error');
    const headers = calls[0]!.headers;
    expect(headers[QA_KEY_HEADER]).toBe(getQaSigningKey().keyId);
    expect(verifiesWithPublicKey(getQaSigningKey().publicKey, `GET /qa/picks/${id}\n${headers[QA_TIMESTAMP_HEADER]}`, headers[QA_SIGNATURE_HEADER]!)).toBe(true);

    // Ya resuelta: no vuelve a consultar.
    await syncElementPickFromSpace(done);
    expect(calls).toHaveLength(2);
  });

  it('un fallo del Worker deja la selección pendiente', async () => {
    const { id } = await createElementPick(pickInput(WITH_SPACE));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })));
    expect((await syncElementPickFromSpace(await getElementPick(id))).status).toBe('pending');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'fulfilled', result: 'texto' }), { status: 200 })));
    expect((await syncElementPickFromSpace(await getElementPick(id))).status).toBe('pending');
  });

  it('rechaza una respuesta demasiado grande y un origen que no es de un Worker', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x'.repeat(2_600_000), { status: 200 })));
    await expect(fetchSpacePick(SPACE, 'abc')).rejects.toMatchObject({ code: 'EXTERNAL_SERVICE_ERROR' });
    await expect(fetchSpacePick('http://127.0.0.1:8787', 'abc')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
  });

  it('fuera de escritorio no consulta ningún espacio', async () => {
    const { id } = await createElementPick(pickInput(WITH_SPACE));
    delete process.env.GTM_AGENT_DESKTOP_AUTH;
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect((await syncElementPickFromSpace(await getElementPick(id))).status).toBe('pending');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
