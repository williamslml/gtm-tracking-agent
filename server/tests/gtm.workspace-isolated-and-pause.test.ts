/** Workspace aislado a pedido, y pausar o reanudar un tag con su motivo. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import {
  gtm_create_isolated_workspace,
  gtm_pause_tag,
  gtm_quick_preview_check,
  gtm_unpause_tag,
} from '../src/mcp/tools/gtm.tools.js';
import { getPauseReasons, recordAgentEntity } from '../src/gtm/attribution.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_create_isolated_workspace', () => {
  it('crea un workspace nuevo con el nombre pedido, sin tocar el workspace acumulado', async () => {
    const client = { createWorkspace: vi.fn().mockResolvedValue('ws-aislado') };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_create_isolated_workspace('demo', 'Cambio urgente', 'lo pidió marketing para hoy');

    expect(client.createWorkspace).toHaveBeenCalledWith(property, 'Cambio urgente');
    expect(result).toEqual({ workspaceId: 'ws-aislado' });
  });
});

describe('gtm_quick_preview_check', () => {
  const html = (name: string, extra: object = {}) => ({
    name,
    type: 'html',
    parameter: [{ key: 'html', value: '<script>(</script>' }],
    ...extra,
  });
  const js = (name: string) => ({ name, type: 'jsm', parameter: [{ key: 'javascript', value: 'function(){(' }] });

  it('avisa de los tags HTML y las variables de JavaScript que GTM no compila', async () => {
    const client = {
      quickPreview: vi.fn().mockResolvedValue({ compilerError: false }),
      listTags: vi.fn().mockResolvedValue([
        html('Suelto', { parameter: [{ key: 'html', value: '{{Solo del suelto}}' }] }),
        html('Antes'),
        html('Con trigger', {
          firingTriggerId: ['1'],
          setupTag: [{ tagName: 'Antes' }],
          parameter: [{ key: 'html', value: '{{En uso}}' }],
        }),
      ]),
      listTriggers: vi.fn().mockResolvedValue([{ triggerId: '1' }]),
      listVariables: vi.fn().mockResolvedValue([js('En uso'), js('Solo del suelto'), js('Sin uso')]),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_quick_preview_check('demo', 'ws1');

    expect(result.notChecked).toEqual({ tags: ['Suelto'], variables: ['Solo del suelto', 'Sin uso'] });
  });

  it('si no se pudo leer el workspace, lo dice y conserva el resultado', async () => {
    const client = {
      quickPreview: vi.fn().mockResolvedValue({}),
      listTags: vi.fn().mockRejectedValue(new Error('cuota')),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    expect(await gtm_quick_preview_check('demo', 'ws1')).toMatchObject({ compilerError: false, notChecked: null });
  });
});

describe('gtm_pause_tag / gtm_unpause_tag', () => {
  it('gtm_pause_tag conserva el resto del tag, cambia paused a true, y guarda el motivo', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    const client = {
      getTag: vi.fn().mockResolvedValue({ tagId, name: '[Agent] GA4', type: 'gaawe', paused: false }),
      updateTag: vi.fn().mockResolvedValue({}),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_pause_tag('demo', 'ws1', tagId, 'el evento no llegó al dataLayer tras 3 intentos');

    expect(client.updateTag).toHaveBeenCalledWith(property, 'ws1', tagId, {
      tagId,
      name: '[Agent] GA4',
      type: 'gaawe',
      paused: true,
    });
    const reasons = await getPauseReasons('demo', [tagId]);
    expect(reasons[tagId]).toBe('el evento no llegó al dataLayer tras 3 intentos');
  });

  it('guarda el motivo antes de pausar, y lo quita si GTM rechaza el cambio', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    let atUpdate: string | undefined;
    const client = {
      getTag: vi.fn().mockResolvedValue({ tagId, type: 'gaawe', paused: false }),
      updateTag: vi.fn(async () => {
        atUpdate = (await getPauseReasons('demo', [tagId]))[tagId];
        throw new Error('403');
      }),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await expect(gtm_pause_tag('demo', 'ws1', tagId, 'motivo')).rejects.toThrow('403');
    expect(atUpdate).toBe('motivo');
    expect(await getPauseReasons('demo', [tagId])).toEqual({});
  });

  it('conserva el motivo si GTM pausó y la respuesta se cortó', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    let paused = false;
    const client = {
      getTag: vi.fn(async () => ({ tagId, type: 'gaawe', paused })),
      updateTag: vi.fn(async () => {
        paused = true;
        throw new Error('red');
      }),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await expect(gtm_pause_tag('demo', 'ws1', tagId, 'motivo')).rejects.toThrow('red');
    expect(await getPauseReasons('demo', [tagId])).toEqual({ [tagId]: 'motivo' });
  });

  it('gtm_unpause_tag pone paused en false y borra el motivo guardado', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    const client = {
      getTag: vi.fn().mockResolvedValue({ tagId, name: '[Agent] GA4', type: 'gaawe', paused: true }),
      updateTag: vi.fn().mockResolvedValue({}),
    };
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await gtm_pause_tag('demo', 'ws1', tagId, 'motivo previo');

    await gtm_unpause_tag('demo', 'ws1', tagId);

    expect(client.updateTag).toHaveBeenCalledWith(property, 'ws1', tagId, expect.objectContaining({ paused: false }));
    const reasons = await getPauseReasons('demo', [tagId]);
    expect(reasons[tagId]).toBeUndefined();
  });
});
