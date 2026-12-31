/** Conflictos entre workspaces: cuál corresponde a cada entidad y con qué datos se resuelve. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import { gtm_get_workspace_status, gtm_resolve_conflict, gtm_sync_workspace } from '../src/mcp/tools/gtm.tools.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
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
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);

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
    vi.mocked(getGtmClient).mockReturnValue(client as never);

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
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_sync_workspace('demo', 'ws1');

    expect(result.synced).toBe(false);
    expect(result.remainingConflicts).toEqual([
      { entityType: 'trigger', entityId: 'tr1', entityName: '[Agent] Click' },
    ]);
  });
});

describe('gtm_sync_workspace con error', () => {
  it('si GTM informa que la sincronización falló, no la da por hecha', async () => {
    const client = fakeClient({ syncWorkspace: vi.fn().mockResolvedValue({ syncStatus: { syncError: true } }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_sync_workspace('demo', 'ws1')).rejects.toMatchObject({ code: 'GTM_API_ERROR' });
  });
});

describe('gtm_resolve_conflict', () => {
  const conflict = {
    entityInWorkspace: { tag: { tagId: 't1', name: 'versión del agente' } },
    entityInBaseVersion: { tag: { tagId: 't1', name: 'versión externa' } },
  };

  it("favor='workspace' manda la entidad del lado workspace", async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_resolve_conflict('demo', 'ws1', 'tag', 't1', 'workspace');

    expect(client.resolveConflict).toHaveBeenCalledWith(property, 'ws1', conflict.entityInWorkspace);
  });

  it("favor='latest' manda la entidad de la versión base", async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_resolve_conflict('demo', 'ws1', 'tag', 't1', 'latest');

    expect(client.resolveConflict).toHaveBeenCalledWith(property, 'ws1', conflict.entityInBaseVersion);
  });

  it('un trigger con el mismo número no se confunde con el tag', async () => {
    const other = {
      entityInWorkspace: { trigger: { triggerId: 't1', name: 'Clic' } },
      entityInBaseVersion: { trigger: { triggerId: 't1' } },
    };
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [other, conflict] }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await gtm_resolve_conflict('demo', 'ws1', 'tag', 't1', 'workspace');
    expect(client.resolveConflict).toHaveBeenCalledWith(property, 'ws1', conflict.entityInWorkspace);
  });

  it('lanza GTM_NOT_FOUND si no hay ningún conflicto para ese entityId', async () => {
    const client = fakeClient({ getWorkspaceStatus: vi.fn().mockResolvedValue({ mergeConflict: [conflict] }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_resolve_conflict('demo', 'ws1', 'tag', 'no-existe', 'workspace')).rejects.toMatchObject({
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
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_resolve_conflict('demo', 'ws1', 'tag', 't1', 'latest')).rejects.toMatchObject({
      code: 'GTM_CONFLICT',
    });
    expect(client.resolveConflict).not.toHaveBeenCalled();
  });
});
