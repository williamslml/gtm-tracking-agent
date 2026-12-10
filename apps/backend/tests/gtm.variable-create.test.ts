/**
 * gtm_create_variable — la variable que faltaba para que un tag de plataforma
 * pueda leer los datos del evento ({{DataLayer - <parámetro>}}).
 *
 * Caso central: Data Layer Variable (`type: 'v'`) con `name` = path del
 * dataLayer (`event_data.section`) y `dataLayerVersion: 2`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/attribution.js', () => ({
  withAgentPrefix: (name: string) => (name.startsWith('[Agent]') ? name : `[Agent] ${name}`),
  ensureAgentFolder: vi.fn().mockResolvedValue(undefined),
  recordAgentEntity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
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
    createVariable: vi
      .fn()
      .mockResolvedValue({ variableId: 'var-1', name: '[Agent] DataLayer - section', type: 'v' }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_create_variable', () => {
  it('crea la Data Layer Variable con el prefijo [Agent], la mueve a la carpeta del agente y la registra', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_create_variable('demo', 'ws1', DATA_LAYER_VARIABLE);

    expect(client.createVariable).toHaveBeenCalledWith(property, 'ws1', {
      name: '[Agent] DataLayer - section',
      type: 'v',
      parameter: DATA_LAYER_VARIABLE.parameter,
    });
    expect(ensureAgentFolder).toHaveBeenCalledWith(client, property, 'ws1', { variableId: ['var-1'] });
    expect(recordAgentEntity).toHaveBeenCalledWith('demo', 'variable', 'var-1');
    expect(result).toMatchObject({
      entityType: 'variable',
      entityId: 'var-1',
      name: '[Agent] DataLayer - section',
    });
  });

  it('no duplica el prefijo si el nombre ya lo trae', async () => {
    const client = fakeClient({
      createVariable: vi.fn().mockResolvedValue({ variableId: 'var-2', name: '[Agent] DataLayer - option', type: 'v' }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await gtm_create_variable('demo', 'ws1', { name: 'raro', type: 'v', parameter: nestedParameter as never });

    expect(client.createVariable).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ parameter: nestedParameter })
    );
  });

  it('falla cerrado (GTM_API_ERROR) si GTM no devuelve variableId, y no registra nada', async () => {
    const client = fakeClient({ createVariable: vi.fn().mockResolvedValue({ name: '[Agent] sin id', type: 'v' }) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_create_variable('demo', 'ws1', DATA_LAYER_VARIABLE)).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_API_ERROR',
    });
    expect(ensureAgentFolder).not.toHaveBeenCalled();
    expect(recordAgentEntity).not.toHaveBeenCalled();
  });
});
