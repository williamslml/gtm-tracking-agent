/** Tags que usan un trigger o una variable: la unidad de QA es el tag con todo lo que lo compone. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveContextHeadIds } from '../src/gtm/tag-context.js';
import { getGtmClient, getProperty } from '../src/gtm/client.js';

vi.mock('../src/gtm/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gtm/client.js')>();
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

const ALIAS = 'ctx-test';
const WORKSPACE_ID = 'ws-ctx';

const property = {
  alias: ALIAS,
  accountId: 'acc',
  containerId: 'cont',
  credentialsRef: 'ref',
  containerPublicId: 'GTM-CTX001',
};

function fakeTag(tagId: string, name: string, raw: Record<string, unknown> = {}): Record<string, unknown> {
  return { tagId, name, ...raw };
}

function fakeVariable(variableId: string, name: string): Record<string, unknown> {
  return { variableId, name, type: 'dlv' };
}

let mockClient: {
  listTags: ReturnType<typeof vi.fn>;
  listTriggers: ReturnType<typeof vi.fn>;
  listVariables: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  mockClient = {
    listTags: vi.fn(async () => []),
    listTriggers: vi.fn(async () => []),
    listVariables: vi.fn(async () => []),
  };
  vi.mocked(getGtmClient).mockReturnValue(mockClient as never);
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('resolveContextHeadIds', () => {
  it('tag → devuelve el mismo tag como cabecera, con el nombre que ya tenía el caller', async () => {
    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'tag-1', 'tag', '[Agent] click - Hero');
    // El nombre es el real, NUNCA el publicId del contenedor ni un ID interno.
    expect(heads).toEqual([{ entityType: 'tag', entityId: 'tag-1', entityName: '[Agent] click - Hero' }]);
    expect(heads[0].entityName).not.toBe('GTM-CTX001');
    // No llama al cliente de GTM para un tag
    expect(mockClient.listTags).not.toHaveBeenCalled();
  });

  it('tag sin nombre conocido → cae al entityId (nunca al publicId del contenedor)', async () => {
    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'tag-9', 'tag');
    expect(heads).toEqual([{ entityType: 'tag', entityId: 'tag-9', entityName: 'tag-9' }]);
    expect(mockClient.listTags).not.toHaveBeenCalled();
  });

  it('trigger → tags cuyo firingTriggerId incluye ese trigger', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'GA4 - purchase', { firingTriggerId: ['trig-1', 'trig-2'] }),
      fakeTag('tag-b', 'GA4 - view', { firingTriggerId: ['trig-3'] }),
    ]);
    mockClient.listVariables.mockResolvedValue([]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'trig-1', 'trigger');
    expect(heads).toHaveLength(1);
    expect(heads[0].entityId).toBe('tag-a');
  });

  it('trigger → también los que lo usan como excepción o dentro de un grupo', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-excepcion', 'A', { firingTriggerId: ['trig-9'], blockingTriggerId: ['trig-1'] }),
      fakeTag('tag-grupo', 'B', { firingTriggerId: ['trig-grupo'] }),
      fakeTag('tag-otro', 'C', { firingTriggerId: ['trig-9'] }),
    ]);
    mockClient.listTriggers.mockResolvedValue([
      { triggerId: 'trig-1', type: 'click' },
      {
        triggerId: 'trig-grupo',
        type: 'triggerGroup',
        parameter: [{ key: 'triggerIds', type: 'list', list: [{ type: 'triggerReference', value: 'trig-1' }] }],
      },
    ]);
    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'trig-1', 'trigger');
    expect(heads.map((head) => head.entityId)).toEqual(['tag-excepcion', 'tag-grupo']);
  });

  it('variable → también a través de otra variable o de un trigger', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-variable', 'A', { parameter: [{ key: 'value', value: '{{Limpia}}' }] }),
      fakeTag('tag-trigger', 'B', { firingTriggerId: ['trig-1'] }),
      fakeTag('tag-otro', 'C', { firingTriggerId: ['trig-2'] }),
    ]);
    mockClient.listTriggers.mockResolvedValue([
      { triggerId: 'trig-1', filter: [{ parameter: [{ key: 'arg0', value: '{{dlv - valor}}' }] }] },
      { triggerId: 'trig-2' },
    ]);
    mockClient.listVariables.mockResolvedValue([
      fakeVariable('var-1', 'dlv - valor'),
      { ...fakeVariable('var-2', 'Limpia'), parameter: [{ key: 'input', value: '{{dlv - valor}}' }] },
    ]);
    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads.map((head) => head.entityId)).toEqual(['tag-variable', 'tag-trigger']);
  });

  it('variable → también la encuentra dentro de una tabla de parámetros (lista de maps) y en medio de un texto', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-tabla', 'GA4 - evento', {
        parameter: [
          {
            key: 'eventSettingsTable',
            type: 'list',
            list: [{ type: 'map', map: [{ key: 'parameterValue', value: '{{dlv - valor}}' }] }],
          },
        ],
      }),
      fakeTag('tag-html', 'HTML', { parameter: [{ key: 'html', value: '<script>x({{dlv - valor}})</script>' }] }),
      fakeTag('tag-otro', 'Otro', { parameter: [{ key: 'html', value: '{{dlv - otra}}' }] }),
    ]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - valor')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads.map((h) => h.entityId).sort()).toEqual(['tag-html', 'tag-tabla']);
  });

  it('variable → tags cuyo raw.parameter referencia {{varName}}', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'GA4 - purchase', {
        parameter: [
          { key: 'currency', value: '{{dlv - moneda}}' },
          { key: 'measurementId', value: 'G-XXXX' },
        ],
      }),
      fakeTag('tag-b', 'GA4 - view', {
        parameter: [{ key: 'currency', value: 'G-DEFAULT' }],
      }),
    ]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - moneda')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads).toHaveLength(1);
    expect(heads[0].entityId).toBe('tag-a');
  });

  it('normaliza [Agent] en ambos lados: variable con [Agent], tag sin [Agent] y viceversa', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'GA4 - purchase', {
        parameter: [{ key: 'currency', value: '{{[Agent] dlv - moneda}}' }],
      }),
    ]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - moneda')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads).toHaveLength(1);
    expect(heads[0].entityId).toBe('tag-a');
  });

  it('variable compartida por 2 tags → devuelve ambos', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'Tag A', { parameter: [{ key: 'event', value: '{{dlv - moneda}}' }] }),
      fakeTag('tag-b', 'Tag B', { parameter: [{ key: 'event', value: '{{dlv - moneda}}' }] }),
    ]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - moneda')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads.map((h) => h.entityId).sort()).toEqual(['tag-a', 'tag-b']);
  });

  it('trigger compartido por 2 tags → devuelve ambos (deduplicados)', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'Tag A', { firingTriggerId: ['trig-1'] }),
      fakeTag('tag-b', 'Tag B', { firingTriggerId: ['trig-1'] }),
    ]);
    mockClient.listVariables.mockResolvedValue([]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'trig-1', 'trigger');
    expect(heads.map((h) => h.entityId).sort()).toEqual(['tag-a', 'tag-b']);
  });

  it('trigger huérfano (ningún tag lo usa) → devuelve []', async () => {
    mockClient.listTags.mockResolvedValue([fakeTag('tag-a', 'Tag A', { firingTriggerId: ['trig-other'] })]);
    mockClient.listVariables.mockResolvedValue([]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'trig-1', 'trigger');
    expect(heads).toEqual([]);
  });

  it('variable huérfana → devuelve []', async () => {
    mockClient.listTags.mockResolvedValue([]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - moneda')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads).toEqual([]);
  });

  it('variable con tag que la referencia via list anidada de GTM → la incluye', async () => {
    mockClient.listTags.mockResolvedValue([
      fakeTag('tag-a', 'GA4 - carrito', {
        parameter: [
          {
            key: 'products',
            type: 'list',
            list: [
              { key: 'item_id', value: '{{dlv - item}}' },
              { key: 'quantity', value: '2' },
            ],
          },
        ],
      }),
    ]);
    mockClient.listVariables.mockResolvedValue([fakeVariable('var-1', 'dlv - item')]);

    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'var-1', 'variable');
    expect(heads).toHaveLength(1);
    expect(heads[0].entityId).toBe('tag-a');
  });
});
