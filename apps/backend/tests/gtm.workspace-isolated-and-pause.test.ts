/**
 * gtm_create_isolated_workspace (ARCHITECTURE.md 5.3) y gtm_pause_tag/
 * gtm_unpause_tag (sección 11, publicación parcial) — mockean GtmClient,
 * su comportamiento real ya está cubierto en gtm.client.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { gtm_create_isolated_workspace, gtm_pause_tag, gtm_unpause_tag } from '../src/mcp/tools/gtm.tools.js';
import { getPauseReasons, recordAgentEntity } from '../src/gtm/attribution.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_create_isolated_workspace('demo', 'Cambio urgente', 'lo pidió marketing para hoy');

    expect(client.createWorkspace).toHaveBeenCalledWith(property, 'Cambio urgente');
    expect(result).toEqual({ workspaceId: 'ws-aislado' });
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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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

  it('gtm_unpause_tag pone paused en false y borra el motivo guardado', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    const client = {
      getTag: vi.fn().mockResolvedValue({ tagId, name: '[Agent] GA4', type: 'gaawe', paused: true }),
      updateTag: vi.fn().mockResolvedValue({}),
    };
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);
    await gtm_pause_tag('demo', 'ws1', tagId, 'motivo previo');

    await gtm_unpause_tag('demo', 'ws1', tagId);

    expect(client.updateTag).toHaveBeenCalledWith(property, 'ws1', tagId, expect.objectContaining({ paused: false }));
    const reasons = await getPauseReasons('demo', [tagId]);
    expect(reasons[tagId]).toBeUndefined();
  });
});
