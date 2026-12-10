/**
 * PLAN carpeta GTM Tracking Agent + Sincronizar, Cambio 1 — findUnmanagedAgentEntities/
 * cleanupDeletedManagedEntities. Usa la DB real en memoria (agent_managed_entities,
 * mismo patrón que approval.publish-split.test.ts) y un GtmClient falso.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanupDeletedManagedEntities, findUnmanagedAgentEntities } from '../src/gtm/folder-sync.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { recordAgentEntity, listAgentManagedEntities } from '../src/gtm/attribution.js';

vi.mock('../src/gtm/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gtm/client.js')>();
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

const ALIAS = `folder-sync-test-${Math.random()}`;
const WORKSPACE_ID = 'ws-sync';
const property = { alias: ALIAS, accountId: 'acc', containerId: 'cont', credentialsRef: 'ref' };

const GTM_AGENT_FOLDER = { folderId: 'folder-agent', name: 'GTM Tracking Agent' };
const OTHER_FOLDER = { folderId: 'folder-other', name: 'Otra carpeta' };

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listFolders: vi.fn().mockResolvedValue([GTM_AGENT_FOLDER]),
    listWorkspaces: vi.fn().mockResolvedValue([{ workspaceId: WORKSPACE_ID }]),
    listTags: vi.fn().mockResolvedValue([]),
    listTriggers: vi.fn().mockResolvedValue([]),
    listVariables: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('findUnmanagedAgentEntities', () => {
  it('sin carpeta "GTM Tracking Agent" en el workspace, no hay nada que descubrir', async () => {
    const client = fakeClient({ listFolders: vi.fn().mockResolvedValue([OTHER_FOLDER]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    expect(await findUnmanagedAgentEntities(ALIAS, WORKSPACE_ID)).toEqual([]);
  });

  it('un tag dentro de la carpeta GTM Tracking Agent pero sin registrar en agent_managed_entities aparece como descubierto', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        { tagId: 'tag-nuevo', name: 'Creado a mano', parentFolderId: GTM_AGENT_FOLDER.folderId },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const discovered = await findUnmanagedAgentEntities(ALIAS, WORKSPACE_ID);

    expect(discovered).toEqual([{ entityType: 'tag', entityId: 'tag-nuevo', name: 'Creado a mano' }]);
  });

  it('un tag dentro de la carpeta GTM Tracking Agent pero YA gestionado no se vuelve a ofrecer', async () => {
    await recordAgentEntity(ALIAS, 'tag', 'tag-gestionado');
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        { tagId: 'tag-gestionado', name: '[Agent] Ya gestionado', parentFolderId: GTM_AGENT_FOLDER.folderId },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    expect(await findUnmanagedAgentEntities(ALIAS, WORKSPACE_ID)).toEqual([]);
  });

  it('un tag ajeno al agente que NO está en la carpeta GTM Tracking Agent nunca se descubre, aunque no esté gestionado', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        { tagId: 'tag-ajeno', name: 'De otro equipo', parentFolderId: OTHER_FOLDER.folderId },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    expect(await findUnmanagedAgentEntities(ALIAS, WORKSPACE_ID)).toEqual([]);
  });
});

describe('cleanupDeletedManagedEntities', () => {
  it('una fila gestionada cuya entidad ya no existe en GTM se limpia sola', async () => {
    const staleAlias = `${ALIAS}-stale`;
    await recordAgentEntity(staleAlias, 'tag', 'tag-borrado-a-mano');
    const client = fakeClient({ listTags: vi.fn().mockResolvedValue([]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const removedCount = await cleanupDeletedManagedEntities(staleAlias, WORKSPACE_ID);

    expect(removedCount).toBe(1);
    expect(await listAgentManagedEntities(staleAlias)).toEqual([]);
  });

  it('una fila gestionada cuya entidad SIGUE existiendo no se toca', async () => {
    const liveAlias = `${ALIAS}-live`;
    await recordAgentEntity(liveAlias, 'tag', 'tag-vivo');
    const client = fakeClient({ listTags: vi.fn().mockResolvedValue([{ tagId: 'tag-vivo', name: '[Agent] vivo' }]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const removedCount = await cleanupDeletedManagedEntities(liveAlias, WORKSPACE_ID);

    expect(removedCount).toBe(0);
    expect(await listAgentManagedEntities(liveAlias)).toEqual([{ gtmEntityId: 'tag-vivo', entityType: 'tag' }]);
  });
  it('no borra la plantilla instalada ni lo que solo existe en otro workspace del contenedor', async () => {
    const alias = `${ALIAS}-multi`;
    await recordAgentEntity(alias, 'template', 'tpl-1');
    await recordAgentEntity(alias, 'tag', 'tag-aislado');
    const client = fakeClient({
      listWorkspaces: vi.fn().mockResolvedValue([{ workspaceId: WORKSPACE_ID }, { workspaceId: 'ws-aislado' }]),
      listTags: vi.fn(async (_property: unknown, workspaceId: string) =>
        workspaceId === 'ws-aislado' ? [{ tagId: 'tag-aislado', name: 'aislado' }] : []
      ),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const removedCount = await cleanupDeletedManagedEntities(alias, WORKSPACE_ID);

    expect(removedCount).toBe(0);
    expect(await listAgentManagedEntities(alias)).toHaveLength(2);
  });

  it('un trigger borrado no se salva porque exista un tag con el mismo id', async () => {
    const alias = `${ALIAS}-same-id`;
    await recordAgentEntity(alias, 'trigger', '12');
    const client = fakeClient({ listTags: vi.fn().mockResolvedValue([{ tagId: '12', name: 'tag 12' }]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    expect(await cleanupDeletedManagedEntities(alias, WORKSPACE_ID)).toBe(1);
  });
});
