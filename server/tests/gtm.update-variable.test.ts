/** gtm_update_variable: conserva lo no enviado, no rompe referencias y obliga a probar otra vez. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connect } = await import('./helpers/client.js');
const { addEvent, constant, passQa } = await import('./helpers/release.js');
const { connections } = await import('../src/stape/connection.js');
const { recordAgentEntity } = await import('../src/gtm/attribution.js');

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const { computePublishSplit } = await import('../src/approval/publish-split.js');

const setup = async () => {
  const container = await registerTestProperty('sitio');
  const workspaceId = container.workspace().workspaceId;
  const add = async (name: string, value = '1') => {
    const id = container.addVariable({ ...constant(name, value), notes: 'nota' }).variableId!;
    await recordAgentEntity('sitio', 'variable', id);
    return id;
  };
  const base = { propertyAlias: 'sitio', workspaceId };
  return { container, workspaceId, add, base };
};
const value = (text: string) => [{ type: 'template', key: 'value', value: text }];

describe('gtm_update_variable', () => {
  it('cambia lo que llega, conserva el resto y dice quién la usa', async () => {
    const { container, add, base } = await setup();
    const variableId = await add('Moneda');
    await addEvent(container, 'compra', { parameters: { moneda: '{{Moneda}}' } });
    const { call } = await connect();
    const { data, text } = await call('gtm_update_variable', { ...base, variableId, patch: { parameter: value('2') } });
    expect(data, text).toMatchObject({ usedBy: [{ type: 'tag', use: 'lee su valor' }] });
    expect(data.variable.raw).toMatchObject({ name: 'Moneda', type: 'c', notes: 'nota', parameter: value('2') });
  });

  it('al cambiar de tipo descarta los parámetros del anterior', async () => {
    const { add, base } = await setup();
    const variableId = await add('Ruta');
    const { call } = await connect();
    const { data } = await call('gtm_update_variable', { ...base, variableId, patch: { type: 'u' } });
    expect(data.variable.raw.type).toBe('u');
    expect(data.variable.raw.parameter).toBeUndefined();
    expect(data.variable.raw.notes).toBe('nota');
  });

  it('el JavaScript se revisa como al crear', async () => {
    const { add, base } = await setup();
    const variableId = await add('Codigo');
    const { call } = await connect();
    const patch = { type: 'jsm', parameter: [{ type: 'template', key: 'javascript', value: 'function(){eval("1")}' }] };
    const result = await call('gtm_update_variable', { ...base, variableId, patch });
    expect(result.error).toBe(true);
    expect(result.text).toContain('validador');
    expect(fakeGtm.callsTo('gtm_variable_write.update')).toHaveLength(0);
  });

  it('no renombra una variable en uso y nombra quién la usa', async () => {
    const { container, add, base } = await setup();
    const variableId = await add('Moneda');
    await addEvent(container, 'compra', { parameters: { moneda: '{{Moneda}}' } });
    const { call } = await connect();
    const result = await call('gtm_update_variable', { ...base, variableId, patch: { name: 'Divisa' } });
    expect(result.error).toBe(true);
    expect(result.text).toContain('GA4 compra');
    expect(fakeGtm.callsTo('gtm_variable_write.update')).toHaveLength(0);
  });

  it('renombra la que nadie usa y no toca la que el plugin no gestiona', async () => {
    const { container, add, base } = await setup();
    const variableId = await add('Suelta');
    const foreign = container.addVariable(constant('Ajena', '1')).variableId!;
    const { call } = await connect();
    const renamed = await call('gtm_update_variable', { ...base, variableId, patch: { name: 'Nueva' } });
    expect(renamed.data.variable.name).toBe('Nueva');
    const rejected = await call('gtm_update_variable', { ...base, variableId: foreign, patch: { name: 'Otra' } });
    expect(rejected.text).toContain('gtm_adopt_entity');
  });

  it('un tag aprobado que la lee vuelve a necesitar prueba', async () => {
    const { container, workspaceId, add, base } = await setup();
    const variableId = await add('Moneda');
    const { tagId } = await addEvent(container, 'compra', { parameters: { moneda: '{{Moneda}}' } });
    await passQa(container, tagId, 'compra');
    expect((await computePublishSplit('sitio', workspaceId)).toPublish.map((item) => item.tagId)).toContain(tagId);
    const { call } = await connect();
    await call('gtm_update_variable', { ...base, variableId, patch: { parameter: value('otra') } });
    expect((await computePublishSplit('sitio', workspaceId)).toPause).toMatchObject([{ tagId, reason: 'qa-outdated' }]);
  });
});
