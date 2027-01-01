/** gtm_organize_folder: crea la carpeta si falta, mueve sin invalidar pruebas y cuida la del plugin. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connect, decline } = await import('./helpers/client.js');
const { addEvent, constant, passQa } = await import('./helpers/release.js');
const { connections } = await import('../src/stape/connection.js');
const { isManagedEntity } = await import('../src/gtm/attribution.js');

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const { computePublishSplit } = await import('../src/approval/publish-split.js');
const { listChanges } = await import('../src/approval/changes.js');
const { AGENT_FOLDER_NAME } = await import('../src/gtm/attribution.js');

const setup = async () => {
  const container = await registerTestProperty('sitio');
  const event = await addEvent(container, 'compra');
  const foreignId = container.addVariable(constant('Ajena', '1')).variableId!;
  const workspaceId = container.workspace().workspaceId;
  const args = (folderName: string, elements: Array<[string, string]>) => ({
    propertyAlias: 'sitio',
    workspaceId,
    folderName,
    elements: elements.map(([type, id]) => ({ type, id })),
  });
  return { container, workspaceId, ...event, foreignId, args };
};

describe('gtm_organize_folder', () => {
  it('crea la carpeta una vez y mueve lo pedido, sin diálogo tras la primera escritura', async () => {
    const { container, tagId, foreignId, args } = await setup();
    const { call, questions } = await connect();
    const first = await call('gtm_organize_folder', args('  Compras  ', [['tag', tagId]]));
    expect(first.data, first.text).toMatchObject({ created: true, folder: { name: 'Compras' } });
    const second = await call('gtm_organize_folder', args('compras', [['variable', foreignId]]));
    expect(second.data).toMatchObject({ created: false, moved: [{ name: 'Ajena' }] });
    expect(container.workspace().folder).toHaveLength(1);
    expect(questions).toHaveLength(1);
  });

  it('mover no cambia la prueba, ni lo vuelve ajeno, ni cuenta como cambio de lo que mide', async () => {
    const { container, workspaceId, tagId, args } = await setup();
    await passQa(container, tagId, 'compra');
    const published = container.publishWorkspace();
    await passQa(container, tagId, 'compra');
    const { call } = await connect();
    await call('gtm_organize_folder', args('Otra', [['tag', tagId]]));
    expect(isManagedEntity('sitio', 'tag', tagId)).toBe(true);
    const split = await computePublishSplit('sitio', workspaceId);
    expect(split.toPause).toEqual([]);
    expect(split.toPublish.map((item) => item.tagId)).toEqual([tagId]);
    const { tag, trigger, variable } = container.workspace();
    expect(listChanges(published, { tag, trigger, variable })).toMatchObject([{ id: tagId, isFolderOnly: true }]);
  });

  it('la carpeta del plugin solo admite lo gestionado', async () => {
    const { container, tagId, foreignId, args } = await setup();
    const { call } = await connect();
    const result = await call(
      'gtm_organize_folder',
      args(AGENT_FOLDER_NAME.toUpperCase(), [
        ['tag', tagId],
        ['variable', foreignId],
      ])
    );
    expect(result.text).toContain('Ajena');
    expect(container.workspace().folder).toEqual([]);
    const own = await call('gtm_organize_folder', args(AGENT_FOLDER_NAME, [['tag', tagId]]));
    expect(own.data.folder.name).toBe(AGENT_FOLDER_NAME);
  });

  it('con algo que no existe no mueve nada, y el nombre vacío o largo se rechaza', async () => {
    const { container, tagId, args } = await setup();
    const { call } = await connect();
    const missing = await call(
      'gtm_organize_folder',
      args('Compras', [
        ['tag', tagId],
        ['trigger', '999'],
      ])
    );
    expect(missing.text).toContain('trigger 999');
    expect((await call('gtm_organize_folder', args('   ', [['tag', tagId]]))).error).toBe(true);
    expect((await call('gtm_organize_folder', args('x'.repeat(101), [['tag', tagId]]))).error).toBe(true);
    expect(container.workspace().folder).toEqual([]);
  });

  it('si no acepta la primera escritura, no hace nada', async () => {
    const { tagId, args } = await setup();
    const { call } = await connect(decline);
    expect((await call('gtm_organize_folder', args('Compras', [['tag', tagId]]))).error).toBe(true);
    expect(fakeGtm.writes()).toEqual([]);
  });
});
