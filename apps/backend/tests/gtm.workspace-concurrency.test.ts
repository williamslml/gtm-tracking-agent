/**
 * Ver ARCHITECTURE.md sección 9 — concurrencia entre workspaces. La lógica
 * no trivial (encontrar QUÉ conflicto corresponde a un entityId, y con qué
 * datos resolverlo) se prueba acá mockeando el cliente de GTM, sin tocar
 * googleapis.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { gtm_get_workspace_status, gtm_resolve_conflict, gtm_sync_workspace } from '../src/mcp/tools/gtm.tools.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [] }),
    syncWorkspace: vi.fn().mockResolvedValue({ mergeConflict: [] }),
    resolveConflict: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_get_workspace_status', () => {
  it('inSync:true cuando no hay mergeConflict', async () => {
    vi.mocked(getGtmClientForCredential).mockReturnValue(fakeClient() as never);

    const result = await gtm_get_workspace_status('demo', 'ws1');

    expect(result).toEqual({ inSync: true, conflicts: [] });
  });

  it('inSync:false y devuelve la entidad en conflicto, tomada del lado workspace', async () => {
    const client = fakeClient({
      getWorkspaceStatus: vi.fn().mockResolvedValue({
        mergeConflict: [
          {
            entityInWorkspace: { tag: { tagId: 't1', name: '[Agent] GA4' } },
            entityInBaseVersion: { tag: { tagId: 't1', name: 'GA4 (editado afuera)' } },
          },
        ],
      }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_get_workspace_status('demo', 'ws1');

    expect(result.inSync).toBe(false);
    expect(result.conflicts).toEqual([{ entityType: 'tag', entityId: 't1', entityName: '[Agent] GA4' }]);
  });
});

describe('gtm_sync_workspace', () => {
  it('synced:false con los conflictos remanentes tras sincronizar', async () => {
    const client = fakeClient({
      syncWorkspace: vi.fn().mockResolvedValue({
        mergeConflict: [{ entityInWorkspace: { trigger: { triggerId: 'tr1', name: '[Agent] Click' } } }],
      }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_sync_workspace('demo', 'ws1');

    expect(result.synced).toBe(false);
    expect(result.remainingConflicts).toEqual([
      { entityType: 'trigger', entityId: 'tr1', entityName: '[Agent] Click' },
    ]);
  });
});

describe('gtm_resolve_conflict', () => {
  const conflict = {
    entityInWorkspace: { tag: { tagId: 't1', name: 'versión del agente' } },
    entityInBaseVersion: { tag: { tagId: 't1', name: 'versión externa' } },
  };

  it("favor='workspace' manda la entidad del lado workspace", async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await gtm_resolve_conflict('demo', 'ws1', 't1', 'workspace');

    expect(client.resolveConflict).toHaveBeenCalledWith(property, 'ws1', conflict.entityInWorkspace);
  });

  it("favor='latest' manda la entidad de la versión base", async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await gtm_resolve_conflict('demo', 'ws1', 't1', 'latest');

    expect(client.resolveConflict).toHaveBeenCalledWith(property, 'ws1', conflict.entityInBaseVersion);
  });

  it('lanza GTM_NOT_FOUND si no hay ningún conflicto para ese entityId', async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_resolve_conflict('demo', 'ws1', 'no-existe', 'workspace')).rejects.toMatchObject({
      code: 'GTM_NOT_FOUND',
    });
    expect(client.resolveConflict).not.toHaveBeenCalled();
  });

  it("lanza GTM_CONFLICT si favor='latest' pero la entidad ya no existe en la versión base", async () => {
    const deletedUpstream = {
      entityInWorkspace: { tag: { tagId: 't1', name: 'versión del agente' } },
      entityInBaseVersion: undefined,
    };
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [deletedUpstream] }) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_resolve_conflict('demo', 'ws1', 't1', 'latest')).rejects.toMatchObject({ code: 'GTM_CONFLICT' });
    expect(client.resolveConflict).not.toHaveBeenCalled();
  });
});
