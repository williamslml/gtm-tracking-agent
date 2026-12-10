/**
 * Contexto completo del tag: la
 * unidad de QA es el contexto del tag (tag + lo que lo compone). Este test
 * valida `resolveContextHeadIds` — la función que resuelve los tags
 * propietarios de una entidad compartida (trigger o variable) a partir del
 * raw de GTM.
 *
 * Se usa un GtmClient falso; la DB real no interviene.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveContextHeadIds } from '../src/gtm/tag-context.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';

vi.mock('../src/gtm/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gtm/client.js')>();
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});
vi.mock('../src/gtm/credentials.js', () => ({
  resolveAgentCredential: vi.fn(async () => ({ source: 'service_account' })),
}));

const ALIAS = 'ctx-test';
const WORKSPACE_ID = 'ws-ctx';

const property = { alias: ALIAS, accountId: 'acc', containerId: 'cont', credentialsRef: 'ref', containerPublicId: 'GTM-CTX001' };

function fakeTag(tagId: string, name: string, raw: Record<string, unknown> = {}): Record<string, unknown> {
  return { tagId, name, ...raw };
}

function fakeVariable(variableId: string, name: string): Record<string, unknown> {
  return { variableId, name, type: 'dlv' };
}

let mockClient: {
  listTags: ReturnType<typeof vi.fn>;
  listVariables: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  mockClient = { listTags: vi.fn(async () => []), listVariables: vi.fn(async () => []) };
  vi.mocked(getGtmClientForCredential).mockReturnValue(mockClient as never);
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('resolveContextHeadIds', () => {
  it('tag → devuelve el mismo tag como cabecera, con el nombre que ya tenía el caller', async () => {
    const heads = await resolveContextHeadIds(ALIAS, WORKSPACE_ID, 'tag-1', 'tag', '[Agent] click - Hero');
    // El nombre es el real, NUNCA el publicId del contenedor (bug real: el Panel
    // de Pendientes mostraba `GTM-CTX001` en vez de lo que se estaba trackeando).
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