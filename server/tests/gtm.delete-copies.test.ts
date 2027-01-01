/** gtm_delete_elements cuando el mismo elemento está en más de un workspace. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connect } = await import('./helpers/client.js');
const { addEvent, specFor } = await import('./helpers/release.js');
const { connections } = await import('../src/stape/connection.js');
const { isManagedEntity } = await import('../src/gtm/attribution.js');
const { registerPendingItem } = await import('../src/gtm/pending-items.js');
const { readState } = await import('../src/store/state.js');
const { GtmClient } = await import('../src/gtm/client.js');

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const setup = async () => {
  const container = await registerTestProperty('sitio');
  const { tagId } = await addEvent(container, 'compra');
  container.publishWorkspace();
  const main = container.workspace();
  const copy = container.addWorkspace('Campaña');
  // El del principal ya lo registró `addEvent`.
  await registerPendingItem(
    'sitio',
    copy.workspaceId,
    { entityType: 'tag', entityId: tagId, entityName: 'GA4 compra' },
    specFor('compra')
  );
  const ref = (workspaceId: string) => ({ propertyAlias: 'sitio', workspaceId, type: 'tag', id: tagId });
  const pending = async () => readState().pendingItems.map((item) => item.workspaceId);
  const has = (workspaceId: string) => container.workspace(workspaceId).tag.some((item) => item.tagId === tagId);
  return { tagId, main: main.workspaceId, copy: copy.workspaceId, ref, pending, has };
};

describe('borrar lo que está en dos workspaces', () => {
  it('borrar una copia no suelta la otra ni sus pendientes', async () => {
    const { tagId, main, copy, ref, pending, has } = await setup();
    const { call } = await connect();
    const { data, text } = await call('gtm_delete_elements', { elements: [ref(copy)] });
    expect(data, text).toMatchObject({ deleted: [{ id: tagId }], failed: [] });
    expect([has(main), has(copy)]).toEqual([true, false]);
    expect(isManagedEntity('sitio', 'tag', tagId)).toBe(true);
    expect(await pending()).toEqual([main]);
  });

  it('pedidas las dos, borra las dos, las distingue en el diálogo y olvida el elemento', async () => {
    const { tagId, main, copy, ref, pending, has } = await setup();
    const { call, questions } = await connect();
    const { data, text } = await call('gtm_delete_elements', { elements: [ref(main), ref(copy)] });
    expect(data.deleted, text).toHaveLength(2);
    expect(questions[0]).toContain('en el workspace «Campaña»');
    expect([has(main), has(copy)]).toEqual([false, false]);
    expect(isManagedEntity('sitio', 'tag', tagId)).toBe(false);
    expect(await pending()).toEqual([]);
  });

  it('si no se puede leer el otro workspace, conserva la gestión', async () => {
    const { tagId, main, copy, ref } = await setup();
    const list = GtmClient.prototype.listTags;
    vi.spyOn(GtmClient.prototype, 'listTags').mockImplementation(function (this: InstanceType<typeof GtmClient>, ...a) {
      return a[1] === main ? Promise.reject(new Error('sin red')) : list.apply(this, a);
    });
    const { call } = await connect();
    await call('gtm_delete_elements', { elements: [ref(copy)] });
    expect(isManagedEntity('sitio', 'tag', tagId)).toBe(true);
  });
});
