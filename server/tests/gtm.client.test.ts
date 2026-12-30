/** Cliente de GTM sobre la conexión de Stape: destino de cada llamada, listados completos, workspaces y errores. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { pickDefaultWorkspaceId } from '../src/gtm/api/workspaces.js';
import { getGtmClient, getProperty, type GtmPropertyRecord } from '../src/gtm/client.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

let container: FakeContainer;
let property: GtmPropertyRecord;
let ws: string;
const location = () => ({ accountId: container.accountId, containerId: container.containerId });

beforeEach(async () => {
  fakeGtm.reset();
  await registerTestProperty('otra');
  container = await registerTestProperty('sitio');
  property = await getProperty('sitio');
  ws = container.workspace().workspaceId;
});

describe('destino de cada llamada', () => {
  it('versiones: crear, leer y borrar van al contenedor de la propiedad', async () => {
    const client = getGtmClient();
    const { containerVersion } = await client.createVersion(property, ws, 'agent-qa-123');
    const containerVersionId = containerVersion!.containerVersionId!;
    expect(fakeGtm.callsTo('gtm_workspace_write.createVersion')).toEqual([
      expect.objectContaining({
        ...location(),
        workspaceId: ws,
        createOrUpdateConfig: expect.objectContaining({ name: 'agent-qa-123' }),
      }),
    ]);
    expect(await client.getVersion(property, containerVersionId)).toMatchObject({
      containerVersionId,
      name: 'agent-qa-123',
    });
    await client.deleteVersion(property, containerVersionId);
    expect(fakeGtm.callsTo('gtm_version_write.remove')).toEqual([
      expect.objectContaining({ ...location(), containerVersionId }),
    ]);
    expect(container.versions).toEqual([]);
  });

  it('workspace: estado, sincronización y resolución de conflictos', async () => {
    const client = getGtmClient();
    const tag = container.addTag({ name: 'x', type: 'html' });
    container.workspace().conflicts = [{ entityInWorkspace: { tag } }];
    expect((await client.getWorkspaceStatus(property, ws)).mergeConflict).toHaveLength(1);
    await client.resolveConflict(property, ws, { tag });
    expect((await client.syncWorkspace(property, ws)).mergeConflict ?? []).toEqual([]);
    for (const action of ['getStatus', 'resolveConflict', 'sync']) {
      expect(fakeGtm.callsTo(`gtm_workspace_${action === 'getStatus' ? 'read' : 'write'}.${action}`)).toEqual([
        expect.objectContaining({ ...location(), workspaceId: ws }),
      ]);
    }
  });

  it('borrar un tag, un trigger y una variable quita solo esa entidad', async () => {
    const client = getGtmClient();
    const tag = container.addTag({ name: 'a', type: 'html' });
    const trigger = container.addTrigger({ name: 'b', type: 'click' });
    const variable = container.addVariable({ name: 'c', type: 'v' });
    container.addTag({ name: 'queda', type: 'html' });
    await client.deleteTag(property, ws, tag.tagId!);
    await client.deleteTrigger(property, ws, trigger.triggerId!);
    await client.deleteVariable(property, ws, variable.variableId!);
    expect(container.workspace()).toMatchObject({ tag: [{ name: 'queda' }], trigger: [], variable: [] });
  });
});

describe('listados', () => {
  it('trae todas las páginas y solo lo de esa propiedad', async () => {
    for (let i = 0; i < 45; i++) container.addTag({ name: `tag ${i}`, type: 'html' });
    const tags = await getGtmClient().listTags(property, ws);
    expect(tags).toHaveLength(45);
    expect(new Set(tags.map((tag) => tag.tagId)).size).toBe(45);
    expect(fakeGtm.callsTo('gtm_tag_read.list').every((args) => args.containerId === container.containerId)).toBe(true);
  });

  it('cuentas y contenedores, con su ID público', async () => {
    const client = getGtmClient();
    expect(await client.listAccounts()).toEqual([{ accountId: '100', name: 'Cuenta 100' }]);
    expect(await client.listContainers('100')).toContainEqual({
      containerId: container.containerId,
      name: container.name,
      publicId: container.publicId,
    });
    fakeGtm.reset();
    expect(await client.listAccounts()).toEqual([]);
  });
});

describe('workspaces', () => {
  it('reutiliza el workspace por defecto y crea uno solo si el contenedor no tiene', async () => {
    const client = getGtmClient();
    expect(await client.getOrCreateDefaultWorkspace(property)).toBe(ws);
    expect(fakeGtm.writes()).toEqual([]);
    container.workspaces.length = 0;
    const created = await client.getOrCreateDefaultWorkspace(property);
    expect(container.workspaces).toMatchObject([{ workspaceId: created, name: 'Default Workspace' }]);
  });

  it('createWorkspace siempre crea uno nuevo', async () => {
    const created = await getGtmClient().createWorkspace(property, 'Cambio urgente');
    expect(created).not.toBe(ws);
    expect(container.workspaces).toHaveLength(2);
  });

  it('sin «Default Workspace» nunca elige el dedicado a instalar el SDK', () => {
    const sdk = { workspaceId: '1', name: '[Agent] Instalación del SDK' };
    expect(pickDefaultWorkspaceId([sdk, { workspaceId: '2', name: 'Renombrado' }])).toBe('2');
    expect(
      pickDefaultWorkspaceId([
        { workspaceId: '3', name: 'Otro' },
        { workspaceId: '4', name: 'Default Workspace' },
      ])
    ).toBe('4');
    expect(pickDefaultWorkspaceId([sdk])).toBeUndefined();
  });
});

describe('errores y límites', () => {
  it.each([
    ['403 Forbidden', 'GTM_PERMISSION_DENIED'],
    ['404 not found', 'GTM_NOT_FOUND'],
    ['409 conflict', 'GTM_CONFLICT'],
    ['429 quota exceeded', 'GTM_QUOTA_EXCEEDED'],
  ])('%s se informa como %s', async (text, code) => {
    fakeGtm.fail('gtm_tag_read.list', text, 10);
    await expect(getGtmClient().listTags(property, ws)).rejects.toMatchObject({ name: 'AppError', code });
  });

  it('el cliente no tiene ninguna función para publicar', () => {
    const client = getGtmClient();
    const names = [...Object.getOwnPropertyNames(client), ...Object.getOwnPropertyNames(Object.getPrototypeOf(client))];
    expect(names.filter((name) => /publish|setLatest|rollback/i.test(name))).toEqual([]);
  });
});
