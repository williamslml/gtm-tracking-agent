import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGateway, type StapeCall } from '../src/stape/gateway.js';
import { stapeServerUrl } from '../src/stape/servers.js';
import { updateRecord } from '../src/stape/store.js';
import { createSync } from '../src/stape/sync.js';

const connect = (...servers: Array<'gtm' | 'ga4'>) =>
  updateRecord((record) => {
    for (const server of servers) record[server] = { tokens: { access_token: 'acceso', token_type: 'Bearer' } };
  });
const google: StapeCall = async (_path, _server, tool, args = {}) => {
  if (tool === 'gtm_account_read') return { account: [{ accountId: '10', name: 'Cuenta' }] };
  if (tool === 'gtm_container_read') {
    return args.page === 1
      ? {
          data: [{ containerId: '1', publicId: 'GTM-AAA', name: 'Web', usageContext: ['web'] }],
          pagination: { hasNextPage: true },
        }
      : {
          data: [{ containerId: '2', publicId: 'GTM-BBB', name: 'Servidor', usageContext: ['server'] }],
          pagination: { hasNextPage: false },
        };
  }
  return [
    {
      account: 'accounts/20',
      display_name: 'Analítica',
      property_summaries: [{ property: 'properties/30', display_name: 'Sitio' }],
    },
  ];
};
const clock = () => new Date('2026-12-05T10:00:00Z');

beforeEach(() => vi.unstubAllEnvs());

describe('Sincronizar', () => {
  it('reúne cuentas, contenedores web y propiedades, y guarda la fecha', async () => {
    await connect('gtm', 'ga4');
    const sync = createSync(google, clock);
    const { snapshot, failed } = await sync.sync();
    expect(failed).toEqual([]);
    expect(snapshot).toEqual({
      syncedAt: '2026-12-05T10:00:00.000Z',
      gtm: [{ accountId: '10', name: 'Cuenta', containers: [{ containerId: '1', publicId: 'GTM-AAA', name: 'Web' }] }],
      ga4: [{ accountId: '20', name: 'Analítica', properties: [{ propertyId: '30', name: 'Sitio' }] }],
    });
    expect(await sync.snapshot()).toEqual(snapshot);
  });

  it('conserva lo anterior del servicio que falla e informa cuál fue', async () => {
    await connect('gtm', 'ga4');
    await createSync(google, clock).sync();
    const gtmDown = createGateway(async (server) =>
      server === 'gtm'
        ? { isError: true, content: [{ type: 'text', text: '500' }] }
        : { content: [{ type: 'text', text: JSON.stringify({ result: [] }) }] }
    );
    const { snapshot, failed } = await createSync(gtmDown, clock).sync();
    expect(failed.map((item) => item.server)).toEqual(['gtm']);
    expect(snapshot.gtm).toHaveLength(1);
    expect(snapshot.ga4).toEqual([]);
  });

  it('si Stape cambió sus herramientas, lo explica en vez de fallar', async () => {
    await connect('gtm');
    const renamed = createGateway(async (_server, tool) =>
      Promise.reject(new McpError(ErrorCode.InvalidParams, `Tool ${tool} not found`))
    );
    const { failed } = await createSync(renamed, clock).sync();
    expect(failed).toEqual([
      { server: 'gtm', message: expect.stringMatching(/ya no ofrece la herramienta "gtm_account_read"/) },
    ]);
  });

  it('si no se pudo leer nada, no cambia la fecha de la última sincronización', async () => {
    await connect('gtm');
    await createSync(google, clock).sync();
    const down = createGateway(async () => ({ isError: true, content: [{ type: 'text', text: '500' }] }));
    const { snapshot, failed } = await createSync(down, () => new Date('2026-12-20T10:00:00Z')).sync();
    expect(failed).toHaveLength(1);
    expect(snapshot.syncedAt).toBe('2026-12-05T10:00:00.000Z');
  });

  it('no presenta como vacía una respuesta de Analytics que no entiende', async () => {
    await connect('ga4');
    const { failed } = await createSync(async () => ({ otra: 'forma' }), clock).sync();
    expect(failed).toEqual([{ server: 'ga4', message: expect.stringMatching(/no se pudo leer/) }]);
  });

  it('pide conectar si no hay ninguna conexión', async () => {
    await expect(createSync(google, clock).sync()).rejects.toThrow(/Conecta tu cuenta/);
  });
});

it('la dirección de Stape tiene que ser https y sin credenciales', () => {
  for (const url of ['http://stape.example/mcp', 'https://usuario:clave@stape.example/mcp']) {
    vi.stubEnv('STAPE_GTM_URL', url);
    expect(() => stapeServerUrl('gtm')).toThrow(/https sin credenciales/);
  }
  vi.unstubAllEnvs();
  expect(stapeServerUrl('gtm').protocol).toBe('https:');
});
