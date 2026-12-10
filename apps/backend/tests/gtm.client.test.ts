/**
 * Ver TESTING.md — este es uno de los primeros tests a completar en la
 * Fase 1, junto con environments.test.ts y validator.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  AGENT_SCOPES,
  PUBLISH_SCOPES,
  GtmClient,
  getGtmClient,
  getGtmClientForCredential,
  getPublishGtmClient,
  getPublishGtmClientForCredential,
  resetGtmClientCache,
  type GtmPropertyRecord,
} from '../src/gtm/client.js';

const property: GtmPropertyRecord = {
  alias: 'test-property',
  accountId: 'acc-1',
  containerId: 'cont-1',
  credentialsRef: 'default',
  activeWorkspaceId: null,
  qaEnvironmentId: null,
  organizationId: null,
  containerPublicId: null,
  baseUrl: null,
  description: null,
  trackingSdkTagId: null,
  sdkOrigin: null,
  taggingStyles: ['sdk'],
};

function fakeApi(containerOverrides: Record<string, unknown> = {}, accountOverrides: Record<string, unknown> = {}) {
  return {
    accounts: {
      list: vi.fn(),
      user_permissions: { create: vi.fn(), list: vi.fn(), update: vi.fn(), delete: vi.fn() },
      containers: {
        list: vi.fn(),
        workspaces: {
          list: vi.fn(),
          create: vi.fn(),
          create_version: vi.fn(),
          getStatus: vi.fn(),
          sync: vi.fn(),
          resolve_conflict: vi.fn(),
          tags: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
          triggers: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
          variables: { list: vi.fn(), delete: vi.fn() },
          folders: { list: vi.fn(), create: vi.fn(), moveEntitiesToFolder: vi.fn() },
        },
        versions: { get: vi.fn(), delete: vi.fn(), publish: vi.fn() },
        ...containerOverrides,
      },
      ...accountOverrides,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

describe('gtm client', () => {
  it('AGENT_SCOPES nunca solicita el scope tagmanager.publish', () => {
    expect(AGENT_SCOPES).not.toContain('https://www.googleapis.com/auth/tagmanager.publish');
    expect(AGENT_SCOPES).toContain('https://www.googleapis.com/auth/tagmanager.readonly');
  });

  it('PUBLISH_SCOPES sí incluye tagmanager.publish — es la única lista que puede', () => {
    expect(PUBLISH_SCOPES).toContain('https://www.googleapis.com/auth/tagmanager.publish');
  });

  it('createVersion/getVersion/deleteVersion/publishVersion apuntan al path correcto', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.create_version.mockResolvedValue({
      data: { containerVersion: { containerVersionId: 'v1' } },
    });
    api.accounts.containers.versions.get.mockResolvedValue({ data: { containerVersionId: 'v1', tag: [] } });
    api.accounts.containers.versions.publish.mockResolvedValue({
      data: { containerVersion: { containerVersionId: 'v1' } },
    });
    const client = new GtmClient(api);

    await client.createVersion(property, 'ws1', 'agent-qa-123');
    expect(api.accounts.containers.workspaces.create_version).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1',
      requestBody: { name: 'agent-qa-123' },
    });

    await client.getVersion(property, 'v1');
    expect(api.accounts.containers.versions.get).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/versions/v1',
    });

    await client.deleteVersion(property, 'v1');
    expect(api.accounts.containers.versions.delete).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/versions/v1',
    });

    await client.publishVersion(property, 'v1');
    expect(api.accounts.containers.versions.publish).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/versions/v1',
    });
  });

  it('getWorkspaceStatus/syncWorkspace/resolveConflict apuntan al path correcto', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.getStatus.mockResolvedValue({ data: { mergeConflict: [] } });
    api.accounts.containers.workspaces.sync.mockResolvedValue({ data: { mergeConflict: [] } });
    const client = new GtmClient(api);

    await client.getWorkspaceStatus(property, 'ws1');
    expect(api.accounts.containers.workspaces.getStatus).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1',
    });

    await client.syncWorkspace(property, 'ws1');
    expect(api.accounts.containers.workspaces.sync).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1',
    });

    const entity = { tag: { tagId: 't1', name: 'x' } };
    await client.resolveConflict(property, 'ws1', entity);
    expect(api.accounts.containers.workspaces.resolve_conflict).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1',
      requestBody: entity,
    });
  });

  it('deleteTag/deleteTrigger/deleteVariable apuntan al path correcto', async () => {
    const api = fakeApi();
    const client = new GtmClient(api);

    await client.deleteTag(property, 'ws1', 't1');
    expect(api.accounts.containers.workspaces.tags.delete).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1/tags/t1',
    });

    await client.deleteTrigger(property, 'ws1', 'trg-1');
    expect(api.accounts.containers.workspaces.triggers.delete).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1/triggers/trg-1',
    });

    await client.deleteVariable(property, 'ws1', 'var-1');
    expect(api.accounts.containers.workspaces.variables.delete).toHaveBeenCalledWith({
      path: 'accounts/acc-1/containers/cont-1/workspaces/ws1/variables/var-1',
    });
  });

  it('createContainer llama a accounts.containers.create con parent/requestBody correctos y devuelve containerId/publicId', async () => {
    const api = fakeApi({ create: vi.fn() });
    api.accounts.containers.create.mockResolvedValue({
      data: { containerId: 'cont-nuevo', publicId: 'GTM-ABC123' },
    });
    const client = new GtmClient(api);

    const result = await client.createContainer('acc-1', 'Mi contenedor nuevo', ['web']);

    expect(api.accounts.containers.create).toHaveBeenCalledWith({
      parent: 'accounts/acc-1',
      requestBody: { name: 'Mi contenedor nuevo', usageContext: ['web'] },
    });
    expect(result).toEqual({ containerId: 'cont-nuevo', publicId: 'GTM-ABC123' });
  });

  it('createContainer lanza GTM_API_ERROR si la API no devuelve containerId/publicId', async () => {
    const api = fakeApi({ create: vi.fn() });
    api.accounts.containers.create.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await expect(client.createContainer('acc-1', 'Sin id', ['web'])).rejects.toThrow(
      'GTM no devolvió containerId/publicId'
    );
  });

  it('listAccounts devuelve accountId/name de cada cuenta', async () => {
    const api = fakeApi();
    api.accounts.list.mockResolvedValue({
      data: {
        account: [
          { accountId: 'acc-1', name: 'Cuenta 1' },
          { accountId: 'acc-2', name: 'Cuenta 2' },
        ],
      },
    });
    const client = new GtmClient(api);

    await expect(client.listAccounts()).resolves.toEqual([
      { accountId: 'acc-1', name: 'Cuenta 1' },
      { accountId: 'acc-2', name: 'Cuenta 2' },
    ]);
  });

  it('listAccounts devuelve [] cuando la API no trae ninguna cuenta', async () => {
    const api = fakeApi();
    api.accounts.list.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await expect(client.listAccounts()).resolves.toEqual([]);
  });

  it('listContainers pide accounts/{accountId} y devuelve containerId/name/publicId', async () => {
    const api = fakeApi();
    api.accounts.containers.list.mockResolvedValue({
      data: { container: [{ containerId: 'cont-1', name: 'Web', publicId: 'GTM-ABC' }] },
    });
    const client = new GtmClient(api);

    const result = await client.listContainers('acc-1');

    expect(api.accounts.containers.list).toHaveBeenCalledWith({ parent: 'accounts/acc-1' });
    expect(result).toEqual([{ containerId: 'cont-1', name: 'Web', publicId: 'GTM-ABC' }]);
  });

  it('grantContainerPermission llama a user_permissions.create con accountAccess "user" (nunca "noAccess", la API real de GTM lo rechaza) y containerAccess al permiso pedido', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.create.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.grantContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1', 'approve');

    expect(api.accounts.user_permissions.create).toHaveBeenCalledWith({
      parent: 'accounts/acc-1',
      requestBody: {
        accountId: 'acc-1',
        emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
        accountAccess: { permission: 'user' },
        containerAccess: [{ containerId: 'cont-1', permission: 'approve' }],
      },
    });
    expect(api.accounts.user_permissions.list).not.toHaveBeenCalled();
  });

  it('grantContainerPermission cae a update si create falla porque ya existe un permiso para ese email', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.create.mockRejectedValue({ code: 409 });
    api.accounts.user_permissions.list.mockResolvedValue({
      data: {
        userPermission: [
          { emailAddress: 'sa@ejemplo.iam.gserviceaccount.com', path: 'accounts/acc-1/user_permissions/up-1' },
        ],
      },
    });
    api.accounts.user_permissions.update.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.grantContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1', 'publish');

    expect(api.accounts.user_permissions.update).toHaveBeenCalledWith({
      path: 'accounts/acc-1/user_permissions/up-1',
      requestBody: {
        accountId: 'acc-1',
        emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
        accountAccess: { permission: 'user' },
        containerAccess: [{ containerId: 'cont-1', permission: 'publish' }],
      },
    });
  });

  it('grantContainerPermission FUSIONA con containerAccess existente en vez de reemplazarlo — una cuenta puede tener varios contenedores/propiedades', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.create.mockRejectedValue({ code: 409 });
    api.accounts.user_permissions.list.mockResolvedValue({
      data: {
        userPermission: [
          {
            emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
            path: 'accounts/acc-1/user_permissions/up-1',
            accountAccess: { permission: 'noAccess' },
            containerAccess: [{ containerId: 'cont-otra-propiedad', permission: 'edit' }],
          },
        ],
      },
    });
    api.accounts.user_permissions.update.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.grantContainerPermission(
      'acc-1',
      'sa@ejemplo.iam.gserviceaccount.com',
      'cont-nueva-propiedad',
      'approve'
    );

    // El contenedor de la OTRA propiedad tiene que seguir en la lista — un
    // update que solo mande el contenedor nuevo borraría en silencio el
    // acceso que ya tenía sobre cont-otra-propiedad (UserPermission.update
    // reemplaza el recurso completo, no hace merge del lado de Google).
    expect(api.accounts.user_permissions.update).toHaveBeenCalledWith({
      path: 'accounts/acc-1/user_permissions/up-1',
      requestBody: {
        accountId: 'acc-1',
        emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
        accountAccess: { permission: 'noAccess' },
        containerAccess: [
          { containerId: 'cont-otra-propiedad', permission: 'edit' },
          { containerId: 'cont-nueva-propiedad', permission: 'approve' },
        ],
      },
    });
  });

  it('grantContainerPermission reemplaza (no duplica) la entrada si ya existía permiso para ESE MISMO contenedor — reconfigurar la misma propiedad', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.create.mockRejectedValue({ code: 409 });
    api.accounts.user_permissions.list.mockResolvedValue({
      data: {
        userPermission: [
          {
            emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
            path: 'accounts/acc-1/user_permissions/up-1',
            containerAccess: [{ containerId: 'cont-1', permission: 'read' }],
          },
        ],
      },
    });
    api.accounts.user_permissions.update.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.grantContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1', 'approve');

    expect(api.accounts.user_permissions.update).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: expect.objectContaining({ containerAccess: [{ containerId: 'cont-1', permission: 'approve' }] }),
      })
    );
  });

  it('grantContainerPermission envuelve el error si create falla y no hay ningún permiso existente para ese email', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.create.mockRejectedValue({ code: 403 });
    api.accounts.user_permissions.list.mockResolvedValue({ data: { userPermission: [] } });
    const client = new GtmClient(api);

    await expect(
      client.grantContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1', 'approve')
    ).rejects.toMatchObject({
      name: 'AppError',
    });
  });

  it('revokeContainerPermission FUSIONA: le saca solo la entrada de ESE contenedor, conserva el acceso a los demás de la misma cuenta', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.list.mockResolvedValue({
      data: {
        userPermission: [
          {
            emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
            path: 'accounts/acc-1/user_permissions/up-1',
            accountAccess: { permission: 'user' },
            containerAccess: [
              { containerId: 'cont-1', permission: 'edit' },
              { containerId: 'cont-otra-propiedad', permission: 'edit' },
            ],
          },
        ],
      },
    });
    api.accounts.user_permissions.update.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.revokeContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1');

    expect(api.accounts.user_permissions.update).toHaveBeenCalledWith({
      path: 'accounts/acc-1/user_permissions/up-1',
      requestBody: {
        accountId: 'acc-1',
        emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
        accountAccess: { permission: 'user' },
        containerAccess: [{ containerId: 'cont-otra-propiedad', permission: 'edit' }],
      },
    });
    expect(api.accounts.user_permissions.delete).not.toHaveBeenCalled();
  });

  it('revokeContainerPermission encuentra el permiso aunque esté en la segunda página del listado', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.list
      .mockResolvedValueOnce({ data: { userPermission: [{ emailAddress: 'otra@ejemplo.com', path: 'p-0' }], nextPageToken: 't2' } })
      .mockResolvedValueOnce({
        data: {
          userPermission: [
            {
              emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
              path: 'accounts/acc-1/user_permissions/up-2',
              containerAccess: [{ containerId: 'cont-1', permission: 'publish' }],
            },
          ],
        },
      });
    api.accounts.user_permissions.delete.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.revokeContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1');

    expect(api.accounts.user_permissions.list).toHaveBeenLastCalledWith({ parent: 'accounts/acc-1', pageToken: 't2' });
    expect(api.accounts.user_permissions.delete).toHaveBeenCalledWith({ path: 'accounts/acc-1/user_permissions/up-2' });
  });

  it('revokeContainerPermission borra el UserPermission entero si era el último contenedor al que tenía acceso', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.list.mockResolvedValue({
      data: {
        userPermission: [
          {
            emailAddress: 'sa@ejemplo.iam.gserviceaccount.com',
            path: 'accounts/acc-1/user_permissions/up-1',
            containerAccess: [{ containerId: 'cont-1', permission: 'edit' }],
          },
        ],
      },
    });
    api.accounts.user_permissions.delete.mockResolvedValue({ data: {} });
    const client = new GtmClient(api);

    await client.revokeContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1');

    expect(api.accounts.user_permissions.delete).toHaveBeenCalledWith({ path: 'accounts/acc-1/user_permissions/up-1' });
    expect(api.accounts.user_permissions.update).not.toHaveBeenCalled();
  });

  it('revokeContainerPermission no falla si la Service Account ya no tenía ningún permiso ahí — no hay nada que revocar', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.list.mockResolvedValue({ data: { userPermission: [] } });
    const client = new GtmClient(api);

    await expect(
      client.revokeContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1')
    ).resolves.toBeUndefined();
    expect(api.accounts.user_permissions.update).not.toHaveBeenCalled();
    expect(api.accounts.user_permissions.delete).not.toHaveBeenCalled();
  });

  it('revokeContainerPermission envuelve el error si la API falla', async () => {
    const api = fakeApi();
    api.accounts.user_permissions.list.mockRejectedValue({ code: 500 });
    const client = new GtmClient(api);

    await expect(
      client.revokeContainerPermission('acc-1', 'sa@ejemplo.iam.gserviceaccount.com', 'cont-1')
    ).rejects.toMatchObject({
      name: 'AppError',
    });
  });

  it('createWorkspace crea incondicionalmente, sin reutilizar uno existente', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.create.mockResolvedValue({ data: { workspaceId: 'ws-aislado' } });
    const client = new GtmClient(api);

    const workspaceId = await client.createWorkspace(property, 'Cambio urgente');

    expect(workspaceId).toBe('ws-aislado');
    expect(api.accounts.containers.workspaces.create).toHaveBeenCalledWith({
      parent: 'accounts/acc-1/containers/cont-1',
      requestBody: { name: 'Cambio urgente' },
    });
    expect(api.accounts.containers.workspaces.list).not.toHaveBeenCalled();
  });

  it('lista tags contra el parent correcto', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.tags.list.mockResolvedValue({ data: { tag: [{ tagId: '1', name: 'x' }] } });
    const client = new GtmClient(api);

    const tags = await client.listTags(property, 'ws1');

    expect(api.accounts.containers.workspaces.tags.list).toHaveBeenCalledWith({
      parent: 'accounts/acc-1/containers/cont-1/workspaces/ws1',
    });
    expect(tags).toEqual([{ tagId: '1', name: 'x' }]);
  });

  it('reutiliza el "Default Workspace" existente en vez de crear uno nuevo', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.list.mockResolvedValue({
      data: { workspace: [{ workspaceId: 'ws-default', name: 'Default Workspace' }] },
    });
    const client = new GtmClient(api);

    const workspaceId = await client.getOrCreateDefaultWorkspace(property);

    expect(workspaceId).toBe('ws-default');
    expect(api.accounts.containers.workspaces.create).not.toHaveBeenCalled();
  });

  it('crea un workspace por defecto cuando el contenedor no tiene ninguno', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.list.mockResolvedValue({ data: { workspace: [] } });
    api.accounts.containers.workspaces.create.mockResolvedValue({ data: { workspaceId: 'ws-new' } });
    const client = new GtmClient(api);

    const workspaceId = await client.getOrCreateDefaultWorkspace(property);

    expect(workspaceId).toBe('ws-new');
    expect(api.accounts.containers.workspaces.create).toHaveBeenCalledWith({
      parent: 'accounts/acc-1/containers/cont-1',
      requestBody: { name: 'Default Workspace' },
    });
  });

  it('getGtmClientForCredential sin credencial (u oauth ausente) usa el singleton de Service Account', () => {
    resetGtmClientCache();
    const serviceAccountClient = getGtmClient();

    expect(getGtmClientForCredential(undefined)).toBe(serviceAccountClient);
    expect(getGtmClientForCredential({ source: 'service_account' })).toBe(serviceAccountClient);
  });

  it('getGtmClientForCredential con oauth arma un cliente distinto, NUNCA el singleton de Service Account', () => {
    resetGtmClientCache();
    const serviceAccountClient = getGtmClient();

    const oauthClient = getGtmClientForCredential({
      source: 'oauth',
      accessToken: 'fake-oauth-token',
      accountId: 'acc-1',
    });

    expect(oauthClient).toBeInstanceOf(GtmClient);
    expect(oauthClient).not.toBe(serviceAccountClient);
  });

  it('getGtmClientForCredential con oauth nunca cachea entre llamadas — cada resolución es una instancia nueva', () => {
    const first = getGtmClientForCredential({ source: 'oauth', accessToken: 'token-a', accountId: 'acc-a' });
    const second = getGtmClientForCredential({ source: 'oauth', accessToken: 'token-b', accountId: 'acc-b' });

    expect(first).not.toBe(second);
  });

  it('getPublishGtmClientForCredential sin credencial (u oauth ausente) usa el singleton de publicación (Service Account), nunca el de agente', () => {
    resetGtmClientCache();
    const publishClient = getPublishGtmClient();

    expect(getPublishGtmClientForCredential(undefined)).toBe(publishClient);
    expect(getPublishGtmClientForCredential({ source: 'service_account' })).toBe(publishClient);
  });

  it('getPublishGtmClientForCredential con oauth arma un cliente distinto, NUNCA el singleton de Service Account', () => {
    resetGtmClientCache();
    const publishClient = getPublishGtmClient();

    const oauthClient = getPublishGtmClientForCredential({
      source: 'oauth',
      accessToken: 'fake-publish-oauth-token',
      accountId: 'acc-1',
    });

    expect(oauthClient).toBeInstanceOf(GtmClient);
    expect(oauthClient).not.toBe(publishClient);
  });

  it('envuelve errores de la API de GTM como AppError clasificado por status', async () => {
    const api = fakeApi();
    api.accounts.containers.workspaces.tags.list.mockRejectedValue({ code: 429 });
    const client = new GtmClient(api);

    await expect(client.listTags(property, 'ws1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_QUOTA_EXCEEDED',
      retryable: true,
    });
  });
});

describe('pickDefaultWorkspaceId', () => {
  it('sin "Default Workspace", nunca elige el workspace aislado del SDK', async () => {
    const { pickDefaultWorkspaceId } = await import('../src/gtm/api/workspaces.js');
    expect(
      pickDefaultWorkspaceId([
        { workspaceId: '1', name: 'Instalación del SDK' },
        { workspaceId: '2', name: 'Trabajo' },
      ])
    ).toBe('2');
    expect(pickDefaultWorkspaceId([{ workspaceId: '1', name: '[Agent] Instalación del SDK' }])).toBeUndefined();
  });
});
