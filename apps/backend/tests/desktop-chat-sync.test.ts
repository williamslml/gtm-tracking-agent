/**
 * Historial de chat privado del escritorio (apps/desktop/src/chat-*.cjs):
 * cifrado, clave envuelta, copia local con safeStorage simulado, validación de
 * los canales y decisiones del sincronizador con un Worker simulado. El recorrido
 * contra el Worker real está en apps/cloudflare/src/chat-sync.test.ts.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const chatCrypto: any = load('../../desktop/src/chat-crypto.cjs');
const { chatWrapKeyFor, deriveMaster }: any = load('../../desktop/src/identity-crypto.cjs');
const { createChatKeyStore }: any = load('../../desktop/src/chat-key-store.cjs');
const { createChatSync, orderedSpaces }: any = load('../../desktop/src/chat-sync.cjs');
const { readConversation, readPull, readRemoval }: any = load('../../desktop/src/chat-ipc.cjs');
/* eslint-enable @typescript-eslint/no-explicit-any */

const ORIGIN = 'https://gtm-agent-equipo.cuenta.workers.dev';
/** safeStorage simulado: reversible pero distinto del texto original, para comprobar que se usa. */
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`protegido:${Buffer.from(value, 'utf8').toString('hex')}`, 'utf8'),
  decryptString: (value: Buffer) => {
    const text = value.toString('utf8');
    if (!text.startsWith('protegido:')) throw new Error('no protegido');
    return Buffer.from(text.slice('protegido:'.length), 'hex').toString('utf8');
  },
};

let directory: string;
beforeAll(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-chats-')); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

const conversation = { id: 'conv-1', title: 'Compras', messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hola '.repeat(500) }] }],
  handledPickIds: [], createdAt: 1, updatedAt: 2 };

describe('cifrado del historial', () => {
  it('cifra y descifra una conversación comprimida', () => {
    const key = chatCrypto.generateDataKey();
    const sealed = chatCrypto.encryptConversation(key, 'conv-1', conversation);
    expect(sealed).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('hola');
    // gzip: mucho menor que el JSON repetitivo.
    expect(sealed.length).toBeLessThan(JSON.stringify(conversation).length / 4);
    expect(chatCrypto.decryptConversation(key, 'conv-1', sealed)).toEqual(conversation);
    // Cada cifrado usa otro nonce.
    expect(chatCrypto.encryptConversation(key, 'conv-1', conversation)).not.toBe(sealed);
  });

  it('falla con otra clave, otro identificador o un byte alterado', () => {
    const key = chatCrypto.generateDataKey();
    const sealed = chatCrypto.encryptConversation(key, 'conv-1', conversation);
    expect(() => chatCrypto.decryptConversation(chatCrypto.generateDataKey(), 'conv-1', sealed)).toThrow();
    // El identificador es dato autenticado: no se puede mover una conversación a otra fila.
    expect(() => chatCrypto.decryptConversation(key, 'conv-2', sealed)).toThrow();
    const bytes = Buffer.from(sealed, 'base64url');
    bytes[20] = (bytes[20] ?? 0) ^ 1;
    expect(() => chatCrypto.decryptConversation(key, 'conv-1', bytes.toString('base64url'))).toThrow();
  });

  it('envuelve la clave de datos con la clave derivada de la contraseña', () => {
    const master = deriveMaster('persona@empresa.com', 'contraseña-larga');
    const wrap = chatWrapKeyFor(master);
    expect(wrap).toHaveLength(32);
    expect(wrap.equals(master)).toBe(false);
    const dataKey = chatCrypto.generateDataKey();
    const wrapped = chatCrypto.wrapDataKey(wrap, dataKey);
    expect(wrapped.length).toBeGreaterThanOrEqual(40);
    expect(chatCrypto.unwrapDataKey(wrap, wrapped).equals(dataKey)).toBe(true);
    const otherWrap = chatWrapKeyFor(deriveMaster('persona@empresa.com', 'otra-contraseña'));
    expect(() => chatCrypto.unwrapDataKey(otherWrap, wrapped)).toThrow();
  });

  it('el identificador de copia cambia con la clave, el espacio o la clave guardada', () => {
    const key = chatCrypto.generateDataKey();
    const base = chatCrypto.syncIdFor(key, ORIGIN, 10);
    expect(chatCrypto.syncIdFor(key, ORIGIN, 10)).toBe(base);
    expect(chatCrypto.syncIdFor(key, ORIGIN, 11)).not.toBe(base);
    expect(chatCrypto.syncIdFor(key, 'https://otro.workers.dev', 10)).not.toBe(base);
    expect(chatCrypto.syncIdFor(chatCrypto.generateDataKey(), ORIGIN, 10)).not.toBe(base);
  });
});

describe('copia local de la clave', () => {
  it('se guarda protegida con safeStorage y se borra', async () => {
    const store = createChatKeyStore({ dataDirectory: directory, safeStorage });
    const dataKey = randomBytes(32);
    store.write('cuenta-1', { origin: ORIGIN, dataKey, syncId: 'abc' });
    const read = store.read('cuenta-1');
    expect(read.dataKey.equals(dataKey)).toBe(true);
    expect(read).toMatchObject({ origin: ORIGIN, syncId: 'abc', notice: null });
    expect(store.read('cuenta-2')).toBeNull();
    const files = await import('node:fs/promises').then((fs) => fs.readdir(path.join(directory, 'identities'), { recursive: true }));
    const file = files.map(String).find((name) => name.endsWith('chat-key.bin'))!;
    const raw = await readFile(path.join(directory, 'identities', file), 'utf8');
    expect(raw.startsWith('protegido:')).toBe(true);
    expect(raw).not.toContain(dataKey.toString('base64url'));
    store.clear('cuenta-1');
    expect(store.read('cuenta-1')).toBeNull();
  });

  it('exige la protección del sistema', () => {
    const store = createChatKeyStore({ dataDirectory: directory, safeStorage: { ...safeStorage, isEncryptionAvailable: () => false } });
    expect(() => store.read('cuenta-1')).toThrow();
  });
});

describe('canales chats:*', () => {
  it('validan forma y tamaño', () => {
    expect(readConversation(conversation)).toEqual(conversation);
    expect(() => readConversation({ ...conversation, id: 'con espacio' })).toThrow();
    expect(() => readConversation({ ...conversation, updatedAt: 1.5 })).toThrow();
    expect(() => readConversation({ ...conversation, changedAt: 'ayer' })).toThrow();
    expect(() => readConversation([conversation])).toThrow();
    expect(readPull(undefined)).toEqual({});
    expect(readPull({ since: '12', syncId: 'x' })).toEqual({ since: '12', syncId: 'x' });
    expect(() => readPull({ since: '-1' })).toThrow();
    expect(() => readPull({ memberId: 'otro' })).toThrow();
    expect(readRemoval({ id: 'conv-1', deletedAt: 5 })).toEqual({ id: 'conv-1', deletedAt: 5 });
    expect(() => readRemoval({ id: 'conv-1', deletedAt: 5, memberId: 'otro' })).toThrow();
  });
});

describe('sincronizador', () => {
  it('elige el espacio donde organiza y luego el de alta más antigua', () => {
    const spaces = [
      { workerUrl: 'https://c.workers.dev', role: 'member', joinedAt: 1 },
      { workerUrl: 'https://b.workers.dev', role: 'owner', joinedAt: 9 },
      { workerUrl: 'https://a.workers.dev', role: 'member', joinedAt: 0 },
    ];
    expect(orderedSpaces(spaces).map((space: { workerUrl: string }) => space.workerUrl))
      .toEqual(['https://b.workers.dev', 'https://a.workers.dev', 'https://c.workers.dev']);
  });

  function fakeSync(responses: (method: string, requestPath: string) => unknown) {
    const calls: string[] = [];
    const sync = createChatSync({
      currentAccountId: () => 'cuenta-red',
      wrapKey: () => randomBytes(32),
      localSpaces: { list: () => [{ workerUrl: ORIGIN, role: 'member', joinedAt: 1, name: 'E', key: 'k' }] },
      client: { request: async ({ method, path: requestPath }: { method: string; path: string }) => {
        calls.push(`${method} ${requestPath}`);
        return responses(method, requestPath);
      } },
      keyStore: createChatKeyStore({ dataDirectory: directory, safeStorage }),
    });
    return { sync, calls };
  }

  it('sin red no crea una clave nueva', async () => {
    const { sync, calls } = fakeSync(() => ({ ok: false, status: 0, error: 'network_error' }));
    expect(await sync.status()).toEqual({ ok: true, state: 'unavailable' });
    expect(await sync.push(conversation)).toEqual({ ok: false, error: 'unavailable' });
    expect(calls.every((call) => call.startsWith('GET'))).toBe(true);
  });

  it('sin espacios no hay dónde guardar', async () => {
    const sync = createChatSync({
      currentAccountId: () => 'cuenta-sola', wrapKey: () => randomBytes(32), localSpaces: { list: () => [] },
      client: { request: async () => { throw new Error('no debería llamar'); } },
      keyStore: createChatKeyStore({ dataDirectory: directory, safeStorage }),
    });
    expect(await sync.status()).toEqual({ ok: true, state: 'no_space' });
  });

  it('sin sesión no hace nada', async () => {
    const sync = createChatSync({
      currentAccountId: () => null, wrapKey: () => null, localSpaces: { list: () => [] },
      client: { request: async () => { throw new Error('no debería llamar'); } },
      keyStore: createChatKeyStore({ dataDirectory: directory, safeStorage }),
    });
    expect(await sync.pull({})).toEqual({ ok: false, error: 'signed_out' });
  });
});
