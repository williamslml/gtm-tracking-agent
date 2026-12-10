import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CHAT_CIPHERTEXT_BYTES } from './routes/private-chats.js';
import { createTestSpace, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

type Device = ReturnType<TestSpace['device']>;

const WRAPPED = 'A'.repeat(80);
const blob = (label: string, length = 64) => `${label}${'x'.repeat(Math.max(0, length - label.length))}`;
const put = (device: Device, id: string, updatedAt: number, ciphertext = blob(`c-${id}-${updatedAt}`)) =>
  device.request('PUT', `/v1/me/chats/${id}`, { updatedAt, ciphertext });
const remove = (device: Device, id: string, updatedAt: number) => device.request('DELETE', `/v1/me/chats/${id}?updatedAt=${updatedAt}`);
const list = async (device: Device, since = '0') => (await device.request('GET', `/v1/me/chats?since=${since}`)).data;

describe('clave del historial privado', () => {
  it('se crea una sola vez y solo la ve su dueño', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    expect((await owner.request('GET', '/v1/me/chat-key')).data).toEqual({ wrappedKey: null });
    expect((await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: WRAPPED, mode: 'create' })).data).toMatchObject({ updatedAt: expect.any(Number) });
    expect(await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: 'B'.repeat(80), mode: 'create' }))
      .toMatchObject({ status: 409, error: 'key_exists' });
    expect((await owner.request('GET', '/v1/me/chat-key')).data).toMatchObject({ wrappedKey: WRAPPED });
    // Otra persona del espacio no la recibe, ni aunque organice.
    expect((await guest.request('GET', '/v1/me/chat-key')).data).toEqual({ wrappedKey: null });
    // La auditoría no guarda la clave.
    expect(JSON.stringify(space.database.rows('SELECT * FROM audit_events'))).not.toContain(WRAPPED);
  });

  it('reemplazarla conserva el historial salvo que se pida descartarlo', async () => {
    const owner = await space.owner();
    await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: WRAPPED, mode: 'create' });
    await put(owner, 'a', 1000);
    expect((await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: 'B'.repeat(80), mode: 'replace' })).status).toBe(200);
    expect((await list(owner)).chats).toHaveLength(1);
    await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: 'C'.repeat(80), mode: 'replace', discardChats: true });
    expect((await list(owner)).chats).toEqual([]);
    expect((await owner.request('GET', '/v1/me/chat-key')).data.wrappedKey).toBe('C'.repeat(80));
  });

  it('rechaza claves con formato inválido', async () => {
    const owner = await space.owner();
    for (const body of [{ wrappedKey: 'corta', mode: 'create' }, { wrappedKey: `${WRAPPED}+`, mode: 'create' },
      { wrappedKey: WRAPPED, mode: 'otro' }, { wrappedKey: WRAPPED, mode: 'replace', discardChats: 'sí' }]) {
      expect(await owner.request('PUT', '/v1/me/chat-key', body)).toMatchObject({ status: 400 });
    }
  });
});

describe('conversaciones privadas', () => {
  it('cada persona ve solo sus filas', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    await put(owner, 'del-dueno', 1000);
    await put(guest, 'de-integrante', 1000);
    expect((await list(owner)).chats.map((chat: any) => chat.id)).toEqual(['del-dueno']);
    expect((await list(guest)).chats.map((chat: any) => chat.id)).toEqual(['de-integrante']);
    // El mismo identificador en otra persona es otra fila: no pisa ni borra la ajena.
    await put(guest, 'del-dueno', 5000);
    await remove(guest, 'del-dueno', 6000);
    expect((await list(owner)).chats).toMatchObject([{ id: 'del-dueno', deleted: false, updatedAt: 1000 }]);
  });

  it('gana la versión más nueva y el cursor solo trae lo que cambió', async () => {
    const owner = await space.owner();
    expect((await put(owner, 'a', 2000)).data).toEqual({ applied: true, updatedAt: 2000, deleted: false });
    const first = await list(owner);
    expect(first.chats).toMatchObject([{ id: 'a', updatedAt: 2000, ciphertext: blob('c-a-2000') }]);
    expect((await list(owner, first.next)).chats).toEqual([]);

    expect((await put(owner, 'a', 1500)).data).toEqual({ applied: false, updatedAt: 2000, deleted: false });
    expect((await list(owner, first.next)).chats).toEqual([]);
    await put(owner, 'a', 3000);
    expect((await list(owner, first.next)).chats).toMatchObject([{ id: 'a', updatedAt: 3000 }]);
  });

  it('las eliminaciones quedan como marca y no se reviven con una copia vieja', async () => {
    const owner = await space.owner();
    await put(owner, 'a', 1000);
    const before = await list(owner);
    expect((await remove(owner, 'a', 2000)).data).toEqual({ applied: true, updatedAt: 2000, deleted: true });
    expect((await list(owner, before.next)).chats).toEqual([{ id: 'a', updatedAt: 2000, deleted: true, ciphertext: null }]);
    expect(space.database.rows("SELECT ciphertext FROM private_chats WHERE conversation_id = 'a'")).toEqual([{ ciphertext: '' }]);
    expect((await put(owner, 'a', 1500)).data).toMatchObject({ applied: false, deleted: true });
    expect((await put(owner, 'a', 2000)).data).toMatchObject({ applied: false, deleted: true });
    // Una edición posterior a la eliminación sí la vuelve a crear.
    expect((await put(owner, 'a', 2500)).data).toMatchObject({ applied: true });
    // Eliminar algo que nunca se subió también deja la marca para los otros equipos.
    expect((await remove(owner, 'nunca', 100)).data).toMatchObject({ applied: true, deleted: true });
  });

  it('pagina sin perder ni repetir conversaciones', async () => {
    const owner = await space.owner();
    for (let index = 0; index < 55; index++) await put(owner, `c-${index}`, 1000 + index);
    const first = await list(owner);
    expect(first).toMatchObject({ hasMore: true });
    expect(first.chats).toHaveLength(50);
    const second = await list(owner, first.next);
    expect(second).toMatchObject({ hasMore: false });
    const ids = [...first.chats, ...second.chats].map((chat: any) => chat.id);
    expect(new Set(ids).size).toBe(55);
  });

  it('limita el tamaño de cada conversación', async () => {
    const owner = await space.owner();
    const limit = Math.ceil((MAX_CHAT_CIPHERTEXT_BYTES * 4) / 3);
    expect((await put(owner, 'grande', 1000, blob('g', limit))).data).toMatchObject({ applied: true });
    expect(await put(owner, 'enorme', 1000, blob('g', limit + 1))).toMatchObject({ status: 413, error: 'request_too_large' });
    // El resto de las rutas mantiene el límite general.
    expect(await owner.request('PUT', '/v1/me/chat-key', { wrappedKey: WRAPPED, mode: 'create', relleno: 'x'.repeat(300 * 1024) }))
      .toMatchObject({ status: 413 });
  });

  it('valida identificadores, marcas de tiempo y contenido', async () => {
    const owner = await space.owner();
    expect(await put(owner, 'con espacio', 1000)).toMatchObject({ status: 400 });
    expect(await put(owner, 'a', 0)).toMatchObject({ status: 400 });
    expect(await put(owner, 'a', Date.now() + 3 * 24 * 60 * 60 * 1000)).toMatchObject({ status: 400 });
    expect(await put(owner, 'a', 1000, 'no+es+base64url'.repeat(4))).toMatchObject({ status: 400 });
    expect(await remove(owner, 'a', -1)).toMatchObject({ status: 400 });
    expect(await owner.request('GET', '/v1/me/chats?since=abc')).toMatchObject({ status: 400 });
  });

  it('retirar a una persona borra su historial y su clave', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    await guest.request('PUT', '/v1/me/chat-key', { wrappedKey: WRAPPED, mode: 'create' });
    await put(guest, 'privada', 1000);
    await put(owner, 'propia', 1000);
    expect((await owner.request('DELETE', `/v1/members/${guest.memberId}`)).status).toBe(204);
    expect(space.database.rows('SELECT member_id FROM private_chats')).toEqual([{ member_id: owner.memberId }]);
    expect(space.database.rows('SELECT * FROM member_keys')).toEqual([]);
    expect(await guest.request('GET', '/v1/me/chats')).toMatchObject({ status: 403 });
  });
});
