/** gtm_delete_workspace: nunca el predeterminado ni el único, con casilla y limpieza local. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connect, decline } = await import('./helpers/client.js');
const { constant } = await import('./helpers/release.js');
const { connections } = await import('../src/stape/connection.js');
const { isManagedEntity, recordAgentEntity } = await import('../src/gtm/attribution.js');

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const { getProperty, setActiveWorkspace } = await import('../src/gtm/client.js');
const { getMostRecentPendingItemForEntity, registerPendingItem } = await import('../src/gtm/pending-items.js');
const { specFor } = await import('./helpers/release.js');

const setup = async (changes = 1) => {
  const container = await registerTestProperty('sitio');
  const main = container.workspace();
  const other = container.addWorkspace('Campaña');
  const ids: string[] = [];
  for (let index = 0; index < changes; index++) {
    const id = container.addVariable(constant(`Nueva ${index}`, '1'), other.workspaceId).variableId!;
    await recordAgentEntity('sitio', 'variable', id);
    ids.push(id);
  }
  const args = (workspaceId: string) => ({ propertyAlias: 'sitio', workspaceId });
  return { container, main, other, ids, args };
};

describe('gtm_delete_workspace', () => {
  it('lista lo que se pierde, borra y limpia lo local', async () => {
    const { container, other, ids, args } = await setup(18);
    await setActiveWorkspace('sitio', other.workspaceId);
    await registerPendingItem(
      'sitio',
      other.workspaceId,
      { entityType: 'tag', entityId: '99', entityName: 'x' },
      specFor('x')
    );
    const { call, questions } = await connect();
    const { data, text } = await call('gtm_delete_workspace', args(other.workspaceId));
    expect(data, text).toEqual({ workspaceId: other.workspaceId, name: 'Campaña', lostChanges: 18, warnings: [] });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('Variable «Nueva 0» (nuevo)');
    expect(questions[0]).toContain('y 3 más');
    expect(container.workspaces.map((item) => item.name)).toEqual(['Default Workspace']);
    expect((await getProperty('sitio')).activeWorkspaceId).toBeNull();
    expect(await getMostRecentPendingItemForEntity('sitio', '99')).toBeNull();
    expect(isManagedEntity('sitio', 'variable', ids[0]!)).toBe(false);
  });

  it('no borra el predeterminado, el único ni uno cuando no se sabe cuál es', async () => {
    const { container, main, other, args } = await setup();
    const { call, questions } = await connect();
    expect((await call('gtm_delete_workspace', args(main.workspaceId))).text).toContain('predeterminado');
    main.name = 'Renombrado';
    expect((await call('gtm_delete_workspace', args(other.workspaceId))).text).toContain('no se puede saber');
    container.workspaces.splice(0, 1);
    expect((await call('gtm_delete_workspace', args(other.workspaceId))).text).toContain('único');
    expect(questions).toHaveLength(0);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('sin la casilla o si cancela, no borra', async () => {
    const { container, other, args } = await setup();
    for (const answer of [decline, { action: 'accept' as const, content: {} }]) {
      const { call } = await connect(answer);
      expect((await call('gtm_delete_workspace', args(other.workspaceId))).error).toBe(true);
    }
    expect(container.workspaces).toHaveLength(2);
    expect(fakeGtm.writes()).toEqual([]);
  });
});
