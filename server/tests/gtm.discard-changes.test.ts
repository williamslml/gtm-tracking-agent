/** gtm_discard_changes: un diálogo, deja como está publicado y deja fuera lo que no corresponde. */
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

  it('después de una prueba, que ya guardó el cambio en una versión, vuelve igual a lo publicado', async () => {
    const { container, variableId, tagId, edit, args } = await setup();
    edit(variableId);
    container.workspace().tag.find((item) => item.tagId === tagId)!.parentFolderId = '9';
    container.createVersion(container.workspace().workspaceId, 'agent-qa-1');
    container.workspace().base = structuredClone({
      tag: container.workspace().tag,
      trigger: container.workspace().trigger,
      variable: container.workspace().variable,
    }) as never;
    const { call } = await connect();
    const { data, text } = await call('gtm_discard_changes', {
      ...args([
        ['variable', variableId],
        ['tag', tagId],
      ]),
      workspaceId: container.workspace().workspaceId,
    });
    expect(data, text).toMatchObject({ discarded: [{ id: variableId }], failed: [] });
    expect(data.excluded).toMatchObject([{ id: tagId, reason: expect.stringContaining('como lo publicado') }]);
    const restored = container.workspace().variable.find((item) => item.variableId === variableId);
    expect(restored?.parameter?.[0]?.value).toBe('PEN');
  });

  it('lo borrado que una versión posterior ya no tiene queda fuera, con la salida', async () => {
    const { container, workspace, tagId, args } = await setup();
    workspace.tag.splice(0, 1);
    workspace.base.tag = [];
    const { call, questions } = await connect();
    const { data } = await call('gtm_discard_changes', args([['tag', tagId]]));
    expect(data.excluded[0].reason).toContain('gtm_explain_rollback');
    expect(questions).toHaveLength(0);
    expect(container.findTag('GA4 compra')).toBeUndefined();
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
      expect.stringContaining('como lo publicado'),
      expect.stringContaining('gtm_adopt_entity'),
      expect.stringContaining('como lo publicado'),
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
    fakeGtm.fail('gtm_variable_write.update', '403 Forbidden');
    const { call } = await connect(accept);
    const { data } = await call('gtm_discard_changes', args([['variable', variableId]]));
    expect(data).toMatchObject({ discarded: [], failed: [{ id: variableId }] });
    const many = await call(
      'gtm_discard_changes',
      args(Array.from({ length: 51 }, (_, index) => ['tag', String(index)]))
    );
    expect(many.error).toBe(true);
  });

  it('no le devuelve el nombre a una variable que ya leen con el nuevo, salvo que también se descarte quien la lee', async () => {
    const { container, tagId, tag, variableId, variable, args } = await setup();
    variable(variableId).name = 'Divisa';
    variable(variableId).fingerprint = 'renombrada';
    const reader = container.addTag({
      name: 'Nuevo',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '{{Divisa}}' }],
    });
    const { call, questions } = await connect();
    const { data } = await call('gtm_discard_changes', args([['variable', variableId]]));
    expect(data).toMatchObject({ discarded: [], excluded: [{ reason: expect.stringMatching(/«Moneda».*«Nuevo»/) }] });
    expect(questions).toEqual([]);
    expect(variable(variableId).name).toBe('Divisa');

    container.workspace().tag.splice(container.workspace().tag.indexOf(reader), 1);
    tag()!.parameter!.push({ type: 'template', key: 'eventValue', value: '{{Divisa}}' });
    tag()!.fingerprint = 'editado';
    const both = await call(
      'gtm_discard_changes',
      args([
        ['variable', variableId],
        ['tag', tagId],
      ])
    );
    expect(both.data, both.text).toMatchObject({ excluded: [], failed: [] });
    expect(variable(variableId).name).toBe('Moneda');
  });
});
