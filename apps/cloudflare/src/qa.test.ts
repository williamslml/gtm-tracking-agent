import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalize, MAX_PICK_SCREENSHOT_CHARS } from './routes/qa.js';
import { createTestSpace, ORIGIN, type TestSpace } from './testing/space.js';

const load = createRequire(import.meta.url);
const { createQaKeyRegistration } = load('../../desktop/src/qa-key-registration.cjs');

let space: TestSpace;
const folders: string[] = [];
beforeEach(() => { space = createTestSpace(); });
afterEach(() => {
  space.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function qaKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url');
  const keyId = createHash('sha256').update(raw).digest().subarray(0, 16).toString('base64url');
  return { privateKey, keyId, publicKey: raw.toString('base64url') };
}
type QaKey = ReturnType<typeof qaKey>;

const signText = (key: KeyObject, text: string) => sign(null, Buffer.from(text, 'utf8'), key).toString('base64url');

function link(key: QaKey, payload: Record<string, unknown>) {
  return { payload, signature: signText(key.privateKey, canonicalize(payload)), keyId: key.keyId };
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) => space.send(new Request(`${ORIGIN}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://sitio-del-cliente.com', ...headers }, body: JSON.stringify(body),
}));

function poll(key: QaKey, id: string, timestamp = Date.now()) {
  return space.send(new Request(`${ORIGIN}/qa/picks/${id}`, {
    headers: {
      'x-gtm-agent-qa-key': key.keyId,
      'x-gtm-agent-qa-timestamp': String(timestamp),
      'x-gtm-agent-qa-signature': signText(key.privateKey, `GET /qa/picks/${id}\n${timestamp}`),
    },
  }));
}

async function registered() {
  const owner = await space.owner();
  const key = qaKey();
  const result = await owner.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey });
  expect(result).toMatchObject({ ok: true, data: { keyId: key.keyId } });
  return { owner, key };
}

const QA_PAYLOAD = () => ({ baseUrl: 'https://sitio-del-cliente.com/', expectedEvent: 'Click Hero', eventConfig: { id: 'e', name: 'Click Hero' }, exp: Date.now() + 60_000 });
const PICK_ID = '5b7a1c3e-1111-4222-8333-944455556666';
const PICK_PAYLOAD = (exp = Date.now() + 60_000) => ({ id: PICK_ID, triggerType: 'click', purpose: 'discover', draftEventConfig: null, exp });

describe('registro de la clave de QA', () => {
  it('exige un dispositivo del espacio', async () => {
    const key = qaKey();
    expect(await space.device('uid-extraño').request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey }))
      .toMatchObject({ status: 401 });
  });

  it('rechaza un identificador que no corresponde a la clave', async () => {
    const owner = await space.owner();
    const key = qaKey();
    expect(await owner.request('PUT', '/v1/qa/keys', { keyId: qaKey().keyId, publicKey: key.publicKey }))
      .toMatchObject({ status: 400, error: 'invalid_qa_key' });
    expect(await owner.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: 'x' })).toMatchObject({ status: 400 });
  });

  it('renueva sin duplicar, audita solo el alta y no deja la misma clave a nombre de otra persona', async () => {
    const { owner, key } = await registered();
    expect((await owner.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey })).ok).toBe(true);
    expect(space.database.rows('SELECT key_id FROM gtm_agent_qa_keys')).toHaveLength(1);
    expect(space.database.rows("SELECT id FROM audit_events WHERE action = 'qa_key.registered'")).toHaveLength(1);
    const guest = await space.member(owner);
    expect(await guest.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey }))
      .toMatchObject({ status: 409, error: 'qa_key_conflict' });
  });

  it('conserva como máximo 10 claves por persona', async () => {
    const owner = await space.owner();
    const keys = Array.from({ length: 12 }, qaKey);
    for (const [index, key] of keys.entries()) {
      expect((await owner.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey })).ok).toBe(true);
      space.database.exec('UPDATE gtm_agent_qa_keys SET created_at = ? WHERE key_id = ?', index + 1, key.keyId);
    }
    const kept = space.database.rows<{ key_id: string }>('SELECT key_id FROM gtm_agent_qa_keys').map((row) => row.key_id);
    expect(kept).toHaveLength(10);
    expect(kept).not.toContain(keys[0]!.keyId);
  });

  it('el escritorio registra la clave del backend leída de la carpeta de datos', async () => {
    const owner = await space.owner();
    const dataDirectory = mkdtempSync(join(tmpdir(), 'gtm-agent-qa-key-'));
    folders.push(dataDirectory);
    const registration = createQaKeyRegistration({ dataDirectory, client: owner.client, directory: owner.directory });
    owner.directory.save(owner.uid, { workerUrl: ORIGIN, name: 'Equipo', role: 'owner' });
    const spaceKey = owner.directory.list(owner.uid)[0].key as string;

    expect(await registration.register(owner.uid, spaceKey)).toEqual({ ok: false, error: 'qa_key_unavailable' });
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(dataDirectory, 'qa-signing-key.pem'), privateKey.export({ format: 'pem', type: 'pkcs8' }));
    const expected = registration.readPublicKey();
    expect(await registration.register(owner.uid, spaceKey)).toEqual({ ok: true, keyId: expected.keyId });
    expect(space.database.rows('SELECT key_id, public_key FROM gtm_agent_qa_keys'))
      .toEqual([{ key_id: expected.keyId, public_key: expected.publicKey }]);
    await expect(registration.register(owner.uid, 'no-existe')).rejects.toThrow();
  });
});

describe('verificación pública de enlaces de QA', () => {
  it('responde la verificación previa del navegador desde cualquier origen', async () => {
    const response = await space.send(new Request(`${ORIGIN}/qa/verify`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://sitio-del-cliente.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    }));
    expect(response.status).toBeLessThan(300);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('valida una firma correcta y rechaza una alterada sin 4xx', async () => {
    const { key } = await registered();
    const good = await post('/qa/verify', link(key, QA_PAYLOAD()));
    expect(good.status).toBe(200);
    expect(good.headers.get('access-control-allow-origin')).toBe('*');
    expect(good.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await good.json()).toEqual({ valid: true });

    const signed = link(key, QA_PAYLOAD());
    const tampered = { ...signed, payload: { ...signed.payload, expectedEvent: 'Compra Fabricada' } };
    for (const body of [tampered, { ...signed, keyId: qaKey().keyId }, { ...signed, signature: 'x' }, {}]) {
      const response = await post('/qa/verify', body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ valid: false });
    }
  });

  it('acepta el mismo contenido con las claves en otro orden', async () => {
    const { key } = await registered();
    const signed = link(key, QA_PAYLOAD());
    const reordered = Object.fromEntries(Object.entries(signed.payload).reverse());
    expect(await (await post('/qa/verify', { ...signed, payload: reordered })).json()).toEqual({ valid: true });
  });

  it('rechaza un enlace vencido', async () => {
    const { key } = await registered();
    const response = await post('/qa/verify', link(key, { ...QA_PAYLOAD(), exp: Date.now() - 1 }));
    expect(await response.json()).toEqual({ valid: false });
  });

  it('deja de valer al retirar a la persona o el dispositivo', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    const key = qaKey();
    expect((await guest.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey })).ok).toBe(true);
    expect(await (await post('/qa/verify', link(key, QA_PAYLOAD()))).json()).toEqual({ valid: true });
    expect((await owner.request('DELETE', `/v1/members/${guest.memberId}`)).status).toBe(204);
    expect(await (await post('/qa/verify', link(key, QA_PAYLOAD()))).json()).toEqual({ valid: false });

    const { key: ownerKey } = await (async () => {
      const other = qaKey();
      expect((await owner.request('PUT', '/v1/qa/keys', { keyId: other.keyId, publicKey: other.publicKey })).ok).toBe(true);
      return { key: other };
    })();
    space.database.exec('UPDATE devices SET revoked_at = 1 WHERE id = ?', owner.id);
    expect(await (await post('/qa/verify', link(ownerKey, QA_PAYLOAD()))).json()).toEqual({ valid: false });
  });

  it('limita los intentos por IP', async () => {
    const { key } = await registered();
    const body = link(key, QA_PAYLOAD());
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) statuses.push((await post('/qa/verify', body, { 'cf-connecting-ip': '203.0.113.9' })).status);
    expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    expect((await post('/qa/verify', body, { 'cf-connecting-ip': '203.0.113.10' })).status).toBe(200);
    expect(JSON.stringify(space.database.rows('SELECT ip FROM login_attempts'))).not.toContain('203.0.113');
  });
});

describe('selección visual en el Worker', () => {
  it('guarda solo el primer envío y el backend lo lee con su firma', async () => {
    const { key } = await registered();
    expect(await (await poll(key, PICK_ID)).json()).toEqual({ status: 'pending', result: null, screenshot: null });

    const first = await post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD()), result: { selector: '#go' }, screenshot: 'aGVsbG8=' });
    expect(first.status).toBe(200);
    expect(first.headers.get('access-control-allow-origin')).toBe('*');
    const results = await Promise.all([1, 2].map(() => post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD()), result: { selector: '#otro' } })));
    expect(results.map((response) => response.status)).toEqual([409, 409]);

    const read = await poll(key, PICK_ID);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ status: 'fulfilled', result: { selector: '#go' }, screenshot: 'aGVsbG8=' });
  });

  it('rechaza un envío con firma inválida, de otro enlace o vencido', async () => {
    const { key } = await registered();
    const signed = link(key, PICK_PAYLOAD());
    expect((await post(`/qa/picks/${PICK_ID}`, { ...signed, signature: signText(qaKey().privateKey, 'x'), result: {} })).status).toBe(403);
    expect((await post('/qa/picks/otro-id', { ...signed, result: {} })).status).toBe(403);
    expect((await post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD(Date.now() - 1)), result: {} })).status).toBe(410);
    expect((await post(`/qa/picks/${PICK_ID}`, { ...signed, result: 'texto' })).status).toBe(400);
    expect(space.database.rows('SELECT id FROM gtm_agent_qa_picks')).toEqual([]);
  });

  it('acota el resultado y descarta una captura demasiado grande', async () => {
    const { key } = await registered();
    const big = await post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD()), result: { text: 'x'.repeat(70_000) } });
    expect(big.status).toBe(413);
    const response = await post(`/qa/picks/${PICK_ID}`, {
      ...link(key, PICK_PAYLOAD()), result: { ok: true }, screenshot: 'a'.repeat(MAX_PICK_SCREENSHOT_CHARS + 1),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ recorded: true, screenshotDropped: true });
    expect(space.database.rows('SELECT screenshot FROM gtm_agent_qa_picks')).toEqual([{ screenshot: null }]);
  });

  it('solo lo lee la clave que creó el enlace, con una firma reciente', async () => {
    const { key, owner } = await registered();
    await post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD()), result: { ok: true } });
    const other = qaKey();
    expect((await owner.request('PUT', '/v1/qa/keys', { keyId: other.keyId, publicKey: other.publicKey })).ok).toBe(true);
    expect(await (await poll(other, PICK_ID)).json()).toMatchObject({ status: 'pending' });
    expect((await poll(key, PICK_ID, Date.now() - 6 * 60 * 1000)).status).toBe(401);
    const forged = await space.send(new Request(`${ORIGIN}/qa/picks/${PICK_ID}`, {
      headers: { 'x-gtm-agent-qa-key': key.keyId, 'x-gtm-agent-qa-timestamp': String(Date.now()), 'x-gtm-agent-qa-signature': signText(other.privateKey, 'x') },
    }));
    expect(forged.status).toBe(401);
  });

  it('borra las selecciones vencidas al escribir', async () => {
    const { key } = await registered();
    space.database.exec(`INSERT INTO gtm_agent_qa_picks (id, key_id, status, result, created_at, expires_at)
      VALUES ('viejo', ?, 'fulfilled', '{}', 1, 2)`, key.keyId);
    await post(`/qa/picks/${PICK_ID}`, { ...link(key, PICK_PAYLOAD()), result: { ok: true } });
    expect(space.database.rows<{ id: string }>('SELECT id FROM gtm_agent_qa_picks').map((row) => row.id)).toEqual([PICK_ID]);
  });
});

describe('Worker actual sobre el esquema anterior', () => {
  it('pide actualizar el espacio en vez de fallar al registrar la clave', async () => {
    space.close();
    space = createTestSpace({ schemaUpTo: 9 });
    const owner = await space.owner();
    const key = qaKey();
    expect(await owner.request('PUT', '/v1/qa/keys', { keyId: key.keyId, publicKey: key.publicKey }))
      .toMatchObject({ status: 409, error: 'space_update_required' });
    expect(await (await post('/qa/verify', link(key, QA_PAYLOAD()))).json()).toEqual({ valid: false });
  });
});
