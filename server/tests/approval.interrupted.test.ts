/** Lo que se corta a mitad no queda a medias: notas ilegibles, cancelaciones y lecturas que fallan. */
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { addEvent, ALIAS } = await import('./helpers/release.js');
const { connect } = await import('./helpers/client.js');
const { prepareRelease, reviewRelease } = await import('../src/approval/release.js');
const { syncPublished } = await import('../src/catalog/published.js');
const { forgetProperty, getProperty, listProperties, renameProperty } = await import('../src/gtm/client.js');
const { getPendingItem } = await import('../src/gtm/pending-items.js');
const { gtm_create_version } = await import('../src/mcp/tools/gtm-versions.tools.js');
const { gtm_get_or_create_active_workspace } = await import('../src/mcp/tools/gtm.tools.js');
const hooks = await import('../src/requirements/hooks.js');
const { clientPath } = await import('../src/store/notes.js');
const { readState } = await import('../src/store/state.js');

let container: Awaited<ReturnType<typeof registerTestProperty>>;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ['renombrar', () => renameProperty(ALIAS, 'nuevo')],
  ['olvidar', () => forgetProperty(ALIAS)],
])('%s con una nota ilegible falla sin cambiar nada', async (_name, change) => {
  await addEvent(container, 'compra', { qa: true });
  const { client } = await getProperty(ALIAS);
  writeFileSync(clientPath(client, 'decisions.md'), Buffer.from([0x23, 0x20, 0xe9, 0x0a]));
  const before = structuredClone(readState());
  await expect(change()).rejects.toThrow();
  expect((await listProperties()).map((property) => property.alias)).toEqual([ALIAS]);
  expect(readState()).toEqual(before);
});

it('cancelar entre las pausas y la versión reactiva los tags que se pausaron', async () => {
  await addEvent(container, 'compra', { qa: true });
  await addEvent(container, 'registro');
  const controller = new AbortController();
  await expect(
    prepareRelease(
      ALIAS,
      { name: 'Compra' },
      { signal: controller.signal, progress: (done) => void (done === 1 && controller.abort()) }
    )
  ).rejects.toThrow();
  expect(container.versions).toEqual([]);
  expect(container.workspace().tag.filter((tag) => tag.paused)).toEqual([]);
});

it('si no se puede leer el workspace nuevo tras crear una versión, los pendientes se mudan después', async () => {
  const { itemId } = await addEvent(container, 'compra', { qa: true });
  const { activeWorkspaceId } = await getProperty(ALIAS);
  const create = container.createVersion.bind(container);
  vi.spyOn(container, 'createVersion').mockImplementation((...args) => {
    fakeGtm.fail('gtm_workspace_read.list', '500 backendError');
    return create(...args);
  });
  await gtm_create_version(ALIAS, activeWorkspaceId!, 'agent-qa-1');
  const { workspaceId } = await gtm_get_or_create_active_workspace(ALIAS);
  expect(workspaceId).not.toBe(activeWorkspaceId);
  expect((await getPendingItem(itemId)).workspaceId).toBe(workspaceId);
});

it('gtm_sync_published completa las notas aunque otra consulta haya visto antes la publicación', async () => {
  await addEvent(container, 'compra', { qa: true });
  container.publishWorkspace();
  await syncPublished(ALIAS);
  await reviewRelease(ALIAS);
  const notes = { catalog: [], requirements: ['REQ-1'], warnings: [] };
  const onPublished = vi.spyOn(hooks, 'onPublished').mockResolvedValue(notes as never);
  const { call } = await connect();
  const { data, text } = await call('gtm_sync_published', { propertyAlias: ALIAS });
  expect(data, text).toMatchObject({ changed: false, notes });
  expect(onPublished).toHaveBeenCalledWith(ALIAS);
});
