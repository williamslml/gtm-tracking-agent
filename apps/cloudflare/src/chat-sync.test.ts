/**
 * Historial privado de punta a punta: los módulos reales del escritorio
 * (`chat-sync.cjs`, `chat-crypto.cjs`, `chat-key-store.cjs`) contra el Worker real.
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, ORIGIN, type TestSpace } from './testing/space.js';

const load = createRequire(import.meta.url);
const { createChatSync } = load('../../desktop/src/chat-sync.cjs');
const { createChatKeyStore } = load('../../desktop/src/chat-key-store.cjs');

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8'),
};

type Device = ReturnType<TestSpace['device']>;

/**
 * Un equipo de la persona: su sincronizador y la clave derivada de la contraseña que tenga en memoria.
 * Como `identity.chatWrapKey()` en producción, `wrapKey()` entrega una copia nueva en cada llamada:
 * el sincronizador la pone en cero después de usarla. `handed` guarda las copias entregadas.
 */
function computer(device: Device, password: { wrap: Buffer | null }, handed: Buffer[] = []) {
  device.directory.save(device.uid, { workerUrl: ORIGIN, name: 'Equipo', role: 'member' });
  const keyStore = createChatKeyStore({ dataDirectory: device.dataDirectory, safeStorage });
  const wrapKey = () => {
    if (!password.wrap) return null;
    const copy = Buffer.from(password.wrap);
    handed.push(copy);
    return copy;
  };
  const chats = createChatSync({
    currentAccountId: () => device.uid, wrapKey, localSpaces: device.directory, client: device.client, keyStore,
  });
  return { chats, keyStore };
}

const conversation = (id: string, text: string, updatedAt: number) => ({
  id, title: text, messages: [{ id: `${id}-m`, role: 'user', parts: [{ type: 'text', text }] }], handledPickIds: [],
  createdAt: updatedAt, updatedAt,
});

async function setup() {
  const owner = await space.owner();
  const person = await space.member(owner, 'persona@example.com');
  const password = { wrap: randomBytes(32) };
  const first = computer(person, password);
  // Segundo equipo de la misma persona: inicia sesión con su clave.
  const other = space.device(person.uid);
  const login = await space.login(other, person.email, person.key);
  expect(login.ok).toBe(true);
  const second = computer(other, password);
  return { owner, person, password, first, second };
}

describe('historial de chat privado entre equipos', () => {
  it('lo que guarda un equipo lo lee el otro, y nadie más ve el contenido', async () => {
    const { first, second } = await setup();
    expect(await first.chats.push(conversation('c1', 'pedido secreto', 1000))).toEqual({ ok: true, applied: true });

    const pulled = await second.chats.pull({});
    expect(pulled).toMatchObject({ ok: true, restarted: true, unreadable: 0, deleted: [] });
    expect(pulled.conversations).toEqual([conversation('c1', 'pedido secreto', 1000)]);
    // Ambos equipos comparten el mismo identificador de copia.
    expect((await first.chats.status()).syncId).toBe(pulled.syncId);

    // En el Worker solo hay texto cifrado y la clave envuelta.
    const stored = JSON.stringify(space.database.rows('SELECT * FROM private_chats')) +
      JSON.stringify(space.database.rows('SELECT * FROM member_keys')) + JSON.stringify(space.database.rows('SELECT * FROM audit_events'));
    expect(stored).not.toContain('pedido secreto');

    const again = await second.chats.pull({ since: pulled.next, syncId: pulled.syncId });
    expect(again).toMatchObject({ restarted: false, conversations: [] });
    await first.chats.remove({ id: 'c1', deletedAt: 2000 });
    expect((await second.chats.pull({ since: pulled.next, syncId: pulled.syncId })).deleted).toEqual([{ id: 'c1', updatedAt: 2000 }]);
  });

  it('la clave derivada de la contraseña queda en cero después de usarla', async () => {
    const owner = await space.owner();
    const person = await space.member(owner, 'persona@example.com');
    const handed: Buffer[] = [];
    const { chats } = computer(person, { wrap: randomBytes(32) }, handed);
    await chats.status();
    expect(handed.length).toBeGreaterThan(0);
    for (const copy of handed) expect(copy.equals(Buffer.alloc(copy.length))).toBe(true);
  });

  it('la clave de datos no queda en el Worker en claro', async () => {
    const { person, first } = await setup();
    await first.chats.status();
    const dataKey = first.keyStore.read(person.uid).dataKey.toString('base64url');
    const stored = JSON.stringify(space.database.rows('SELECT * FROM member_keys'));
    expect(stored).not.toContain(dataKey);
  });

  it('tras reiniciar con la sesión guardada usa la copia local sin contraseña', async () => {
    const { person, first } = await setup();
    await first.chats.push(conversation('c1', 'hola', 1000));
    const restarted = computer(person, { wrap: null });
    const pulled = await restarted.chats.pull({});
    expect(pulled.conversations.map((item: any) => item.id)).toEqual(['c1']);
  });

  it('sin contraseña en memoria ni copia local queda bloqueado', async () => {
    await setup();
    const locked = computer(space.device('uid-sin-clave'), { wrap: null });
    expect(await locked.chats.status()).toEqual({ ok: true, state: 'locked' });
  });

  it('un restablecimiento en un equipo con la clave conserva el historial', async () => {
    const { person, first, second, password } = await setup();
    await first.chats.push(conversation('c1', 'antes', 1000));
    // Contraseña nueva en el primer equipo: vuelve a envolver la misma clave.
    password.wrap = randomBytes(32);
    first.chats.hooks.sessionChanged();
    const status = await first.chats.status();
    expect(status).toMatchObject({ state: 'ready', notice: null });
    // Otro equipo sin copia local inicia sesión con la contraseña nueva y lee todo.
    second.chats.hooks.signedOut(person.uid);
    second.chats.hooks.sessionChanged();
    const pulled = await second.chats.pull({});
    expect(pulled.conversations.map((item: any) => item.id)).toEqual(['c1']);
    expect(pulled.notice).toBeNull();
  });

  it('un restablecimiento sin la clave empieza otro historial y avisa una vez', async () => {
    const { person, first, second, password } = await setup();
    await first.chats.push(conversation('c1', 'antes', 1000));
    const before = (await first.chats.status()).syncId;
    // Equipo sin copia local y con la contraseña nueva.
    second.chats.hooks.signedOut(person.uid);
    password.wrap = randomBytes(32);
    const status = await second.chats.status();
    expect(status).toMatchObject({ state: 'ready', notice: 'history_reset' });
    expect(status.syncId).not.toBe(before);
    expect((await second.chats.status()).notice).toBeNull();
    expect(space.database.rows('SELECT * FROM private_chats')).toEqual([]);
    // El primer equipo, al volver a comprobar, adopta la clave nueva y lo vuelve a pedir todo.
    first.chats.hooks.sessionChanged();
    const pulled = await first.chats.pull({ since: '0', syncId: before });
    expect(pulled).toMatchObject({ ok: true, restarted: true, conversations: [] });
    expect(pulled.syncId).toBe(status.syncId);
  });

  it('cerrar sesión borra la copia local de la clave', async () => {
    const { person, first } = await setup();
    await first.chats.status();
    expect(first.keyStore.read(person.uid)).not.toBeNull();
    first.chats.hooks.signedOut(person.uid);
    expect(first.keyStore.read(person.uid)).toBeNull();
  });

  it('rechaza conversaciones cifradas demasiado grandes sin enviarlas', async () => {
    const { first } = await setup();
    const big = conversation('grande', '', 1000);
    big.messages[0]!.parts[0]!.text = randomBytes(600 * 1024).toString('base64');
    expect(await first.chats.push(big)).toEqual({ ok: false, error: 'too_large' });
  });
});
