/** Crear variables, en especial la de Data Layer que leen los tags de plataforma. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/attribution.js', () => ({
  ensureAgentFolder: vi.fn().mockResolvedValue(undefined),
  recordAgentEntity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import { ensureAgentFolder, recordAgentEntity } from '../src/gtm/attribution.js';
import { gtm_create_variable } from '../src/mcp/tools/gtm.tools.js';

const property = { alias: 'demo', accountId: 'acc1', containerId: 'cont1' } as never;

const DATA_LAYER_VARIABLE = {
  name: 'DataLayer - section',
  type: 'v',
  parameter: [
    { type: 'template', key: 'name', value: 'event_data.section' },
    { type: 'integer', key: 'dataLayerVersion', value: '2' },
  ],
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    createVariable: vi.fn().mockResolvedValue({ variableId: 'var-1', name: 'DataLayer - section', type: 'v' }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_create_variable', () => {
  it('revisa el código de una variable de JavaScript personalizado', async () => {
    const variable = {
      name: 'JS',
      type: 'jsm' as const,
      parameter: [{ type: 'template' as const, key: 'javascript', value: 'function(){ return eval(x); }' }],
    };
    await expect(gtm_create_variable('demo', 'ws1', variable)).rejects.toThrow(/JavaScript personalizado rechazado/);
    const [bad] = variable.parameter;
    const repeated = { ...variable, parameter: [{ ...bad!, value: 'function(){ return 1; }' }, bad!] };
    await expect(gtm_create_variable('demo', 'ws1', repeated)).rejects.toThrow(/una sola vez/);
  });

  it('crea la Data Layer Variable sin prefijo, la mueve a la carpeta del agente y la registra', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_create_variable('demo', 'ws1', DATA_LAYER_VARIABLE);

    expect(client.createVariable).toHaveBeenCalledWith(property, 'ws1', {
      name: 'DataLayer - section',
      type: 'v',
      parameter: DATA_LAYER_VARIABLE.parameter,
    });
    expect(ensureAgentFolder).toHaveBeenCalledWith(client, property, 'ws1', { variableId: ['var-1'] });
    expect(recordAgentEntity).toHaveBeenCalledWith('demo', 'variable', 'var-1');
    expect(result).toMatchObject({
      entityType: 'variable',
      entityId: 'var-1',
      name: 'DataLayer - section',
    });
  });

  it('respeta un nombre que ya trae el prefijo antiguo', async () => {
    const client = fakeClient({
      createVariable: vi.fn().mockResolvedValue({ variableId: 'var-2', name: '[Agent] DataLayer - option', type: 'v' }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_variable('demo', 'ws1', { ...DATA_LAYER_VARIABLE, name: '[Agent] DataLayer - option' });

    expect(client.createVariable).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ name: '[Agent] DataLayer - option' })
    );
  });

  it('pasa parámetros anidados (list/map) tal cual, sin normalizarlos', async () => {
    const nestedParameter = [
      {
        type: 'list',
        key: 'list',
        list: [
          {
            type: 'map',
            key: 'map',
            map: [
              { type: 'template', key: 'name', value: 'section' },
              { type: 'template', key: 'value', value: '{{DataLayer - section}}' },
            ],
          },
        ],
      },
    ];
    const client = fakeClient({
      createVariable: vi.fn().mockResolvedValue({ variableId: 'var-3', name: '[Agent] raro', type: 'v' }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_variable('demo', 'ws1', { name: 'raro', type: 'v', parameter: nestedParameter as never });

    expect(client.createVariable).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ parameter: nestedParameter })
    );
  });

  it('falla cerrado (GTM_API_ERROR) si GTM no devuelve variableId, y no registra nada', async () => {
    const client = fakeClient({ createVariable: vi.fn().mockResolvedValue({ name: '[Agent] sin id', type: 'v' }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_create_variable('demo', 'ws1', DATA_LAYER_VARIABLE)).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_API_ERROR',
    });
    expect(ensureAgentFolder).not.toHaveBeenCalled();
    expect(recordAgentEntity).not.toHaveBeenCalled();
  });
});
