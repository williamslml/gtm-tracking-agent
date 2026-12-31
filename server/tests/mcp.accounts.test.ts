/** Con qué cuenta de Google trabaja cada cliente: se recuerda en este equipo, nunca en las notas. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { createServer } = await import('../src/mcp/server.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connections } = await import('../src/stape/connection.js');
const { googleSync } = await import('../src/stape/sync.js');
const { confirmWrites, getProperty } = await import('../src/gtm/property-registry.js');
const { updatePropertyState, updateState } = await import('../src/store/state.js');
const { notesRoot } = await import('../src/store/notes.js');

let email: string | null;
const status = () => {
  const one = { state: email ? ('connected' as const) : ('disconnected' as const), email };
  return { gtm: one, ga4: one };
};

async function connect() {
  const { server } = createServer();
  const client = new Client({ name: 'prueba', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text);
  };
}

beforeEach(() => {
  fakeGtm.reset();
  email = 'ana@empresa.test';
  vi.spyOn(connections, 'status').mockImplementation(async () => status());
  vi.spyOn(connections, 'disconnect').mockImplementation(async () => void (email = null));
});

/** La lista que Google devuelve a la cuenta conectada: solo esas propiedades. */
async function visible(...aliases: string[]) {
  const properties = await Promise.all(aliases.map(getProperty));
  vi.spyOn(googleSync, 'sync').mockResolvedValue({
    snapshot: {
      syncedAt: new Date().toISOString(),
      gtm: properties.map((property) => ({
        accountId: property.accountId,
        name: 'Cuenta',
        containers: [{ containerId: property.containerId, publicId: 'GTM-X', name: 'x' }],
      })),
      ga4: [],
    },
    failed: [],
  });
}

describe('cuenta de Google de cada cliente', () => {
  it('se anota al ver sus contenedores y dice a cuál cambiar con otra cuenta conectada', async () => {
    await registerTestProperty('uno', { client: 'Uno' });
    await registerTestProperty('dos', { client: 'Dos' });
    const call = await connect();
    await visible('uno');
    await call('gtm_list_accounts', { refresh: true });
    email = 'beto@empresa.test';
    await visible('dos');
    await call('gtm_list_accounts', { refresh: true });

    expect((await call('gtm_get_connection_status')).clients).toEqual([
      { client: 'Dos', googleAccount: 'beto@empresa.test', isConnected: true },
      { client: 'Uno', googleAccount: 'ana@empresa.test', isConnected: false },
    ]);
    expect(
      (await call('gtm_list_properties')).map((item: { googleAccount: string }) => item.googleAccount).sort()
    ).toEqual(['ana@empresa.test', 'beto@empresa.test']);
  });

  it('no se escribe en las notas compartidas, y un cliente sin dato queda como desconocido', async () => {
    await registerTestProperty('uno', { client: 'Uno' });
    const call = await connect();
    expect((await call('gtm_get_connection_status')).clients).toEqual([
      { client: 'Uno', googleAccount: null, isConnected: false },
    ]);
    confirmWrites(await getProperty('uno'), 'ana@empresa.test');
    const root = notesRoot();
    const notes = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    for (const note of notes)
      expect(readFileSync(join(note.parentPath, note.name), 'utf8')).not.toContain('ana@empresa.test');
  });

  it('quien ya usaba el plugin lo tiene por lo que confirmó antes', async () => {
    await registerTestProperty('uno', { client: 'Uno' });
    updatePropertyState(
      'uno',
      (state) =>
        void (state.writeConfirmed = {
          accountId: '1',
          containerId: '1',
          email: 'ana@empresa.test',
          at: '2026-01-01T00:00:00Z',
        })
    );
    updateState((state) => void (state.clientAccounts = {}));
    expect((await (await connect())('gtm_get_connection_status')).clients[0].googleAccount).toBe('ana@empresa.test');
  });

  it('al cerrar sesión dice qué cuenta se cerró y qué queda conectado', async () => {
    const call = await connect();
    expect(await call('gtm_disconnect', { service: 'gtm' })).toMatchObject({
      disconnected: 'gtm',
      account: 'ana@empresa.test',
      gtm: { state: 'disconnected' },
    });
  });
});
