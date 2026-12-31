import { describe, expect, it, vi } from 'vitest';
import { GtmClient, type GtmPropertyRecord } from '../src/gtm/client.js';
import { createGateway, reconnectError, type Transport } from '../src/stape/gateway.js';
import { createStapeTagmanager } from '../src/stape/tagmanager-facade.js';

const property = { accountId: '10', containerId: '20' } as unknown as GtmPropertyRecord;
const text = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

type Handler = (tool: string, args: Record<string, unknown>) => unknown;

function setup(handler: Handler) {
  const transport = vi.fn<Transport>(async (_server, tool, args) => {
    const value = handler(tool, args);
    return (value as { isError?: boolean } | null)?.isError ? (value as never) : text(value);
  });
  const api = createStapeTagmanager('agent', createGateway(transport));
  return {
    api,
    transport,
    client: new GtmClient(api),
    calls: () => transport.mock.calls.map((call) => [call[1], call[2]] as const),
  };
}

/** Versión repartida por tipos y páginas, como la entrega Stape. */
const version =
  (tags: number, declared = tags): Handler =>
  (_tool, args) => {
    const header = { containerVersionId: '7', name: 'v7', fingerprint: 'huella' };
    const summary = { tagCount: declared, folderCount: 1 };
    const page = Number(args.page ?? 1);
    if (args.resourceType === 'folder')
      return { version: header, summary, folder: [{ folderId: '1' }], folderPagination: { hasNextPage: false } };
    const all = Array.from({ length: tags }, (_, index) => ({ tagId: String(index + 1) }));
    return {
      version: header,
      summary,
      tag: all.slice((page - 1) * 20, page * 20),
      tagPagination: { hasNextPage: page * 20 < tags },
    };
  };

describe('Tag Manager sobre Stape', () => {
  it('reúne todas las páginas de tags y pide la copia al día', async () => {
    const { client, calls } = setup((_tool, args) => ({
      data: [{ tagId: String(args.page), name: `tag ${args.page}` }],
      pagination: { hasNextPage: args.page === 1 },
    }));
    const tags = await client.listTags(property, '3');
    expect(tags.map((tag) => tag.tagId)).toEqual(['1', '2']);
    expect(calls()[0]).toEqual([
      'gtm_tag_read',
      { accountId: '10', containerId: '20', workspaceId: '3', fresh: true, action: 'list', page: 1, itemsPerPage: 20 },
    ]);
  });

  it('arma la versión completa y la compara con su resumen', async () => {
    const { api } = setup(version(25));
    const result = await api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' });
    expect(result.data.tag).toHaveLength(25);
    expect(result.data.folder).toHaveLength(1);
    expect(result.data.fingerprint).toBe('huella');
  });

  it('una versión ya leída cuesta una sola consulta, salvo que cambie su huella', async () => {
    let fingerprint = 'huella';
    const read = version(25);
    const { api, transport } = setup((tool, args) => {
      const result = read(tool, args) as { version: Record<string, unknown> };
      return { ...result, version: { ...result.version, fingerprint } };
    });
    const get = () => api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' });
    await get();
    const first = transport.mock.calls.length;
    expect((await get()).data.tag).toHaveLength(25);
    expect(transport.mock.calls.length).toBe(first + 1);
    fingerprint = 'otra';
    await get();
    expect(transport.mock.calls.length).toBe(first + 1 + first);
  });

  it('falla en vez de devolver una versión incompleta', async () => {
    const { api } = setup(version(3, 4));
    await expect(
      api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' })
    ).rejects.toThrow(/completa/);
  });

  it('no entrega otra versión que la pedida', async () => {
    const { api } = setup(version(1));
    await expect(
      api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/8' })
    ).rejects.toThrow(/lista completa/);
  });

  it.each([null, 'texto', { error: 'x' }, { data: 'x' }, { data: { tag: [] } }])(
    'una respuesta que no se entiende no es una lista vacía: %j',
    async (value) => {
      const { api } = setup(() => value as object);
      await expect(
        api.accounts.containers.workspaces.tags.list({ parent: 'accounts/10/containers/20/workspaces/3' })
      ).rejects.toThrow(/lista completa/);
    }
  );

  it.each([{}, { data: [] }, { tag: [] }, { pagination: { hasNextPage: false } }])(
    'una lista vacía sí lo es: %j',
    async (value) => {
      const { client } = setup(() => value);
      await expect(client.listTags(property, '3')).resolves.toEqual([]);
    }
  );

  it('la fachada no tiene forma de publicar, fijar la última versión ni gestionar usuarios', () => {
    const { api } = setup(version(0));
    const { versions, version_headers, workspaces, environments } = api.accounts.containers;
    expect(Object.keys(versions).sort()).toEqual(['delete', 'get', 'live']);
    expect(Object.keys(version_headers)).toEqual(['list']);
    expect(Object.keys(environments)).toEqual(['list']);
    expect(Object.keys(api.accounts).sort()).toEqual(['containers', 'list']);
    expect(Object.keys(api.accounts.containers)).not.toEqual(expect.arrayContaining(['delete']));
    expect(Object.keys(workspaces)).not.toEqual(expect.arrayContaining(['bulk_update']));
  });

  it('habilita variables integradas enviando la lista en `types`', async () => {
    const { client, calls } = setup(() => ({ builtInVariable: [{ type: 'clickText', name: 'Click Text' }] }));
    await client.createBuiltInVariables(property, '3', ['clickText', 'formId']);
    expect(calls()[0]).toEqual([
      'gtm_built_in_variable_write',
      { accountId: '10', containerId: '20', workspaceId: '3', action: 'create', types: ['clickText', 'formId'] },
    ]);
  });

  it('al actualizar envía la huella aparte y no manda los identificadores como configuración', async () => {
    const { api, calls } = setup(() => ({ tagId: '5' }));
    await api.accounts.containers.workspaces.tags.update({
      path: 'accounts/10/containers/20/workspaces/3/tags/5',
      requestBody: { tagId: '5', path: 'x', fingerprint: 'abc', name: 'Nuevo', type: 'html' } as never,
    });
    expect(calls()[0][1]).toEqual({
      accountId: '10',
      containerId: '20',
      workspaceId: '3',
      tagId: '5',
      action: 'update',
      createOrUpdateConfig: { name: 'Nuevo', type: 'html' },
      fingerprint: 'abc',
    });
  });

  it('conserva la clasificación de errores que usa GtmClient', async () => {
    const { client } = setup(() => ({ isError: true, content: [{ type: 'text', text: '404 not found' }] }));
    await expect(client.listTags(property, '3')).rejects.toMatchObject({ code: 'GTM_NOT_FOUND' });
  });

  it('lo que ya explica la salida llega tal cual', async () => {
    const reconnect = reconnectError('gtm');
    const client = new GtmClient(createStapeTagmanager('agent', async () => Promise.reject(reconnect)));
    await expect(client.listTags(property, '3')).rejects.toBe(reconnect);
  });

  it('lo que respondió Google llega resumido, sin IDs ni nombres internos', async () => {
    const { client } = setup(() => ({ isError: true, content: [{ type: 'text', text: 'Invalid name' }] }));
    const error = await client.listTags(property, '3').catch((reason: unknown) => reason as Error);
    expect((error as Error).message).toContain('«Invalid name»');
    expect((error as Error).message).not.toMatch(/listTags/);
  });

  it('rechaza rutas que no son de Tag Manager', async () => {
    const { api } = setup(() => ({}));
    await expect(
      api.accounts.containers.workspaces.tags.get({ path: 'accounts/1/containers/..%2F/tags/1' })
    ).rejects.toThrow(/no válida/);
  });
});
