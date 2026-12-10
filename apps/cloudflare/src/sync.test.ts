import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestSpace, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

type Device = ReturnType<TestSpace['device']>;

const put = (device: Device, id: string, expectedVersion: number, record: unknown, operationId: string = crypto.randomUUID(), collection = 'catalog') =>
  device.request('PUT', `/v1/sync/${collection}/${id}`, { operationId, expectedVersion, record });
const remove = (device: Device, id: string, expectedVersion: number, operationId: string = crypto.randomUUID()) =>
  device.request('DELETE', `/v1/sync/catalog/${id}?expectedVersion=${expectedVersion}&operationId=${operationId}`);
const changes = async (device: Device, after = '0') => (await device.request('GET', `/v1/sync/catalog?after=${after}`)).data;

describe('documentos compartidos', () => {
  it('comparte cambios entre integrantes con control de versión', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    expect((await put(owner, 'evento', 0, { name: 'compra' })).data.version).toBe(1);
    expect((await guest.request('GET', '/v1/sync/catalog/evento')).data).toMatchObject({ version: 1, record: { name: 'compra' } });
    expect((await put(guest, 'evento', 1, { name: 'purchase' })).data.version).toBe(2);
    expect(await put(owner, 'evento', 1, { name: 'viejo' })).toMatchObject({ status: 409, error: 'sync_conflict' });
    expect(await put(owner, 'evento', 0, { name: 'viejo' })).toMatchObject({ status: 409 });
    expect(await put(owner, 'inexistente', 3, {})).toMatchObject({ status: 409 });
  });

  it('no repite una operación ya confirmada', async () => {
    const owner = await space.owner();
    const first = await put(owner, 'evento', 0, { n: 1 }, 'op-1');
    const retry = await put(owner, 'evento', 0, { n: 1 }, 'op-1');
    expect(retry.data).toEqual(first.data);
    expect(await put(owner, 'evento', 1, { n: 2 }, 'op-1')).toMatchObject({ status: 409, error: 'operation_id_reused' });
    expect(space.database.rows('SELECT version FROM shared_documents')).toEqual([{ version: 1 }]);
    expect(space.database.rows("SELECT * FROM audit_events WHERE action = 'document.updated'")).toHaveLength(1);
  });

  it('propaga las eliminaciones y avanza el cursor', async () => {
    const owner = await space.owner();
    await put(owner, 'a', 0, { n: 1 });
    await put(owner, 'b', 0, { n: 2 });
    const initial = await changes(owner);
    expect(initial.records.map((item: any) => item.id)).toEqual(['a', 'b']);
    expect((await changes(owner, initial.next)).records).toEqual([]);

    expect((await remove(owner, 'a', 1, 'del-1')).data.version).toBe(2);
    expect((await remove(owner, 'a', 1, 'del-1')).data.version).toBe(2);
    const later = await changes(owner, initial.next);
    expect(later.records).toMatchObject([{ id: 'a', deleted: true, record: null, version: 2 }]);
    // Cada documento aparece una vez, con su estado actual.
    expect((await changes(owner)).records.map((item: any) => item.id)).toEqual(['b', 'a']);
    expect(await remove(owner, 'b', 7)).toMatchObject({ status: 409, error: 'sync_conflict' });
  });

  it('entrega todos los cambios por páginas', async () => {
    const owner = await space.owner();
    for (let index = 0; index < 101; index++) await put(owner, `item-${index}`, 0, { index });
    const first = await changes(owner);
    expect(first).toMatchObject({ hasMore: true });
    expect(first.records).toHaveLength(100);
    const second = await changes(owner, first.next);
    expect(second).toMatchObject({ hasMore: false });
    expect(second.records).toHaveLength(1);
  });

  it('parte las páginas grandes por tamaño sin perder documentos', async () => {
    const owner = await space.owner();
    for (let index = 0; index < 6; index++) await put(owner, `grande-${index}`, 0, { text: 'x'.repeat(250 * 1024) });
    const received: string[] = [];
    let page = await changes(owner);
    while (true) {
      received.push(...page.records.map((item: any) => item.id));
      expect(page.records.length).toBeLessThan(6);
      if (!page.hasMore) break;
      page = await changes(owner, page.next);
    }
    expect(received).toHaveLength(6);
    expect(new Set(received).size).toBe(6);
  });

  it('reserva la configuración del espacio a quien organiza', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    expect(await put(guest, 'general', 0, {}, 'op', 'settings')).toMatchObject({ status: 403, error: 'owner_required' });
    expect((await put(owner, 'general', 0, { idioma: 'es' }, 'op', 'settings')).status).toBe(200);
    expect(await guest.request('DELETE', '/v1/sync/settings/general?expectedVersion=1&operationId=x'))
      .toMatchObject({ status: 403 });
    expect((await guest.request('GET', '/v1/sync/settings/general')).data.record).toEqual({ idioma: 'es' });
  });

  it('valida colecciones, identificadores, cursores y tamaño', async () => {
    const owner = await space.owner();
    expect((await owner.request('GET', '/v1/sync/secretos')).status).toBe(400);
    expect((await owner.request('GET', '/v1/sync/catalog?after=abc')).status).toBe(400);
    expect((await put(owner, 'con%20espacio', 0, {})).status).toBe(400);
    expect((await put(owner, 'grande', 0, { text: 'x'.repeat(257 * 1024) })).status).toBe(413);
    // `null` significa «no existe»: un documento vivo no puede guardarse vacío.
    expect(await put(owner, 'vacio', 0, null)).toMatchObject({ status: 400, error: 'invalid_record' });
    expect(space.database.rows('SELECT * FROM shared_documents')).toEqual([]);
  });

  it('niega la sincronización a quien fue retirado', async () => {
    const owner = await space.owner();
    const guest = await space.member(owner);
    await owner.request('DELETE', `/v1/members/${guest.memberId}`);
    expect(await put(guest, 'a', 0, {})).toMatchObject({ status: 403, error: 'access_revoked' });
  });
});
