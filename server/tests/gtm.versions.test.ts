/** Crear y limpiar versiones: nunca se borra una publicada, una preparada ni una de la persona. */
import { GtmClient } from '../src/gtm/client.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { getProperty } from '../src/gtm/client.js';
import { getPendingItem, registerPendingItem } from '../src/gtm/pending-items.js';
import { pruneQaVersions } from '../src/gtm/versions.js';
import {
  gtm_cleanup_discarded_versions,
  gtm_list_discarded_versions,
  gtm_create_version,
  gtm_delete_version,
} from '../src/mcp/tools/gtm.tools.js';
import { updatePropertyState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const ALIAS = 'sitio';
let container: FakeContainer;
const ids = () => container.versions.map((version) => version.containerVersionId);
const addQa = (...list: string[]) =>
  list.forEach((id) => container.addVersion({ containerVersionId: id, name: `agent-qa-${id}` }));
const published = (alias: string, containerVersionId: string) =>
  updatePropertyState(alias, (state) => {
    state.publications.push({
      containerVersionId,
      versionName: null,
      detectedAt: '2026-01-01T00:00:00.000Z',
      source: 'external',
      isRollback: false,
    });
  });

beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
});

describe('pruneQaVersions', () => {
  it('conserva la publicada y las dos más nuevas, y borra el resto', async () => {
    addQa('7', '8', '9', '10', '11');
    container.publish('7');
    expect((await pruneQaVersions(ALIAS)).deleted.sort()).toEqual(['8', '9']);
    expect(ids()).toEqual(['7', '10', '11']);
  });

  it('nunca borra las que ya se publicaron ni las preparadas; las publicadas de otra propiedad no cuentan', async () => {
    addQa('1', '2', '3', '4', '5', '6');
    published(ALIAS, '1');
    published('otra', '3');
    updatePropertyState(ALIAS, (state) => {
      state.preparedVersions.push({ containerVersionId: '2', name: 'Lista', preparedAt: '2026-01-01T00:00:00.000Z' });
    });
    expect((await pruneQaVersions(ALIAS)).deleted.sort()).toEqual(['3', '4']);
    expect(ids()).toEqual(['1', '2', '5', '6']);
  });

  it('nunca toca las versiones con nombre de la persona, aunque sean las más viejas', async () => {
    container.addVersion({ containerVersionId: '1', name: 'Campaña de verano' });
    container.addVersion({ containerVersionId: '2' });
    addQa('3', '4', '5');
    expect((await pruneQaVersions(ALIAS)).deleted).toEqual(['3']);
    expect(ids()).toEqual(['1', '2', '4', '5']);
  });

  it('si no se puede leer la publicada no borra nada', async () => {
    addQa('7', '8', '9', '10');
    container.publish('7');
    fakeGtm.fail('gtm_version_read.live', '403 Forbidden', 5);
    await expect(pruneQaVersions(ALIAS)).rejects.toMatchObject({ code: 'GTM_PERMISSION_DENIED' });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('corta cuando GTM informa que se agotó la cuota, y la próxima corrida termina', async () => {
    addQa('7', '8', '9', '10', '11');
    fakeGtm.fail('gtm_version_write.remove', '429 quota exceeded', 10);
    expect((await pruneQaVersions(ALIAS)).deleted).toEqual([]);
    expect(new Set(fakeGtm.callsTo('gtm_version_write.remove').map((args) => args.containerVersionId))).toEqual(
      new Set(['9'])
    );
    expect(ids()).toHaveLength(5);

    // Con la cuota recuperada.
    fakeGtm['failures'].length = 0;
    expect((await pruneQaVersions(ALIAS)).deleted.sort()).toEqual(['7', '8', '9']);
    expect(ids()).toEqual(['10', '11']);
  });

  it('si una falla por otro motivo sigue con las demás; repetirla sin nada que borrar no hace nada', async () => {
    addQa('7', '8', '9', '10');
    fakeGtm.fail('gtm_version_write.remove', '400 invalid', 1);
    expect((await pruneQaVersions(ALIAS)).deleted).toEqual(['7']);
    expect((await pruneQaVersions(ALIAS)).deleted).toEqual(['8']);
    fakeGtm.calls = [];
    expect((await pruneQaVersions(ALIAS)).deleted).toEqual([]);
    expect(fakeGtm.writes()).toEqual([]);
  });
});

describe('borrar versiones a pedido', () => {
  it('rechaza una publicada o preparada, y con una sola protegida no borra ninguna', async () => {
    addQa('41', '42', '43');
    container.publish('43');
    published(ALIAS, '42');
    expect((await gtm_list_discarded_versions(ALIAS)).map((item) => item.containerVersionId)).toEqual(['41']);
    await expect(gtm_delete_version(ALIAS, '42')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(gtm_delete_version(ALIAS, '43')).rejects.toThrow(/43/);
    await expect(gtm_cleanup_discarded_versions(ALIAS, ['41', '42'])).rejects.toThrow(/No se borró ninguna/);
    expect(ids()).toEqual(['41', '42', '43']);

    await gtm_cleanup_discarded_versions(ALIAS, ['41']);
    expect(ids()).toEqual(['42', '43']);
  });
});

it('no borra una versión creada por una persona aunque nunca se haya publicado', async () => {
  addQa('41');
  container.addVersion({ containerVersionId: '42', name: 'Campaña de enero' });
  await expect(gtm_cleanup_discarded_versions(ALIAS, ['41', '42'])).rejects.toThrow(/no son de prueba del plugin: 42/);
  expect(ids()).toEqual(['41', '42']);
});

it('si GTM no deja borrar una, borra las demás y dice cuál quedó', async () => {
  addQa('41', '42');
  const original = GtmClient.prototype.deleteVersion;
  const spy = vi.spyOn(GtmClient.prototype, 'deleteVersion').mockImplementation(async function (
    this: GtmClient,
    property,
    id
  ) {
    if (id === '42') throw new Error('Google API Error 400');
    return original.call(this, property, id);
  });
  await expect(gtm_cleanup_discarded_versions(ALIAS, ['42', '41'])).rejects.toThrow(
    /Se borraron: 41.*No se pudieron borrar: 42/s
  );
  expect(ids()).toEqual(['42']);
  spy.mockRestore();
});

describe('gtm_create_version', () => {
  it('copia el workspace, sigue en el que GTM dejó y lleva allí los pendientes', async () => {
    container.rotatesWorkspace = true;
    const before = container.workspace().workspaceId;
    container.addTag({ name: 'GA4 - compra', type: 'gaawe' });
    const { id } = await registerPendingItem(
      ALIAS,
      before,
      { entityType: 'tag', entityId: '1', entityName: 'GA4 - compra' },
      { baseUrl: 'https://sitio.test', interactions: [], expectedEvent: 'compra' }
    );

    const { containerVersionId } = await gtm_create_version(ALIAS, before, 'agent-qa-1');

    const after = container.workspace().workspaceId;
    expect(after).not.toBe(before);
    expect(container.version(containerVersionId)?.tag?.map((tag) => tag.name)).toEqual(['GA4 - compra']);
    expect((await getProperty(ALIAS)).activeWorkspaceId).toBe(after);
    expect((await getPendingItem(id)).workspaceId).toBe(after);
    expect(container.liveVersionId).toBeNull();
  });

  it('con conflictos sin resolver o errores de compilación no crea la versión', async () => {
    const workspace = container.workspace();
    workspace.conflicts = [{ entityInWorkspace: { tag: { tagId: '1', name: 'x' } } }];
    await expect(gtm_create_version(ALIAS, workspace.workspaceId, 'v')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    workspace.conflicts = [];
    container.compilerError = true;
    await expect(gtm_create_version(ALIAS, workspace.workspaceId, 'v')).rejects.toMatchObject({
      code: 'GTM_API_ERROR',
    });
    expect(ids()).toEqual([]);
  });

  it('un fallo al limpiar versiones viejas no impide crear la nueva', async () => {
    addQa('1', '2', '3');
    fakeGtm.fail('gtm_version_header_read.list', '403 Forbidden', 5);
    await expect(gtm_create_version(ALIAS, container.workspace().workspaceId, 'agent-qa-4')).resolves.toEqual({
      containerVersionId: '4',
    });
    expect(ids()).toEqual(['1', '2', '3', '4']);
  });
});
