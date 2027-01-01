/** gtm_discard_changes: un diálogo, deja como en la última versión y deja fuera lo que no corresponde. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { accept, connect, decline } = await import('./helpers/client.js');
const { addEvent, constant, passQa } = await import('./helpers/release.js');
const { connections } = await import('../src/stape/connection.js');
const { isManagedEntity, recordAgentEntity } = await import('../src/gtm/attribution.js');

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const { getMostRecentPendingItemForEntity } = await import('../src/gtm/pending-items.js');

const setup = async () => {
  const container = await registerTestProperty('sitio');
  const event = await addEvent(container, 'compra');
  const variableId = container.addVariable(constant('Moneda', 'PEN')).variableId!;
  await recordAgentEntity('sitio', 'variable', variableId);
  const foreignId = container.addVariable(constant('Ajena', '1')).variableId!;
  container.publishWorkspace();
  const workspace = container.workspace();
  const tag = () => workspace.tag.find((item) => item.tagId === event.tagId);
  const variable = (id: string) => workspace.variable.find((item) => item.variableId === id)!;
  const edit = (id: string) => {
    variable(id).parameter = [{ type: 'template', key: 'value', value: 'USD' }];
    variable(id).fingerprint = `editada-${id}`;
  };
  const args = (elements: Array<[string, string]>) => ({
    propertyAlias: 'sitio',
    workspaceId: workspace.workspaceId,
    elements: elements.map(([type, id]) => ({ type, id })),
  });
  return { container, workspace, ...event, variableId, foreignId, tag, variable, edit, args };
};

describe('gtm_discard_changes', () => {
  it('un solo diálogo: recupera lo borrado y deshace lo editado, sin tomarlo como propio', async () => {
    const { container, workspace, tagId, variableId, tag, variable, edit, args } = await setup();
    await passQa(container, tagId, 'compra');
    edit(variableId);
    workspace.tag.splice(0, 1);
    await (await import('../src/gtm/attribution.js')).deleteAgentEntity('sitio', 'tag', tagId);
    const { call, questions } = await connect();
    const { data, text } = await call(
      'gtm_discard_changes',
      args([
        ['tag', tagId],
        ['variable', variableId],
      ])
    );
    expect(data, text).toMatchObject({ excluded: [], failed: [] });
    expect(data.discarded.map((item: { id: string }) => item.id)).toEqual([tagId, variableId]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('se recupera');
    expect(questions[0]).toContain('primer cambio');
    expect(tag()?.name).toBe('GA4 compra');
    expect(variable(variableId).parameter?.[0]?.value).toBe('PEN');
    expect(isManagedEntity('sitio', 'tag', tagId)).toBe(false);
    expect(await getMostRecentPendingItemForEntity('sitio', tagId)).toBeNull();
  });

  it('deja fuera lo nuevo, lo que no cambió y lo editado que no gestiona', async () => {
    const { container, tagId, variableId, foreignId, edit, args } = await setup();
    const added = container.addVariable(constant('Nueva', '1')).variableId!;
    edit(foreignId);
    const { call, questions } = await connect();
    const { data } = await call(
      'gtm_discard_changes',
      args([
        ['variable', added],
        ['tag', tagId],
        ['variable', foreignId],
        ['variable', variableId],
      ])
    );
    expect(data.discarded).toEqual([]);
    expect(data.excluded.map((item: { reason: string }) => item.reason)).toEqual([
      expect.stringContaining('gtm_delete_elements'),
      expect.stringContaining('No tiene cambios'),
      expect.stringContaining('gtm_adopt_entity'),
      expect.stringContaining('No tiene cambios'),
    ]);
    expect(questions).toHaveLength(0);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si la persona no acepta, no cambia nada', async () => {
    const { variableId, variable, edit, args } = await setup();
    edit(variableId);
    const { call } = await connect(decline);
    const result = await call('gtm_discard_changes', args([['variable', variableId]]));
    expect(result.error).toBe(true);
    expect(variable(variableId).parameter?.[0]?.value).toBe('USD');
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('cuenta lo que GTM no pudo revertir y admite hasta 50', async () => {
    const { variableId, edit, args } = await setup();
    edit(variableId);
    fakeGtm.fail('gtm_variable_write.revert', '403 Forbidden');
    const { call } = await connect(accept);
    const { data } = await call('gtm_discard_changes', args([['variable', variableId]]));
    expect(data).toMatchObject({ discarded: [], failed: [{ id: variableId }] });
    const many = await call(
      'gtm_discard_changes',
      args(Array.from({ length: 51 }, (_, index) => ['tag', String(index)]))
    );
    expect(many.error).toBe(true);
  });
});
