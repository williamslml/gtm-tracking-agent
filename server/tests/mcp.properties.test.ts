/** Herramientas de propiedades: diálogos, avisos sobre el SDK publicado y cancelación. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/lib/ssrf-guard.js', async (original) => ({
  ...(await original<object>()),
  assertPublicHttpUrl: vi.fn(async () => undefined),
}));
vi.mock('../src/browser/container-scan.js', async (original) => ({
  ...(await original<object>()),
  scanGtmContainers: vi.fn(),
}));

import { scanGtmContainers } from '../src/browser/container-scan.js';
import { pendingBrowsers } from '../src/browser/sessions.js';
import { getProperty } from '../src/gtm/client.js';
import { getContainerRole, setContainerRole } from '../src/gtm/container-roles.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { createServer } from '../src/mcp/server.js';
import { connections } from '../src/stape/connection.js';
import { googleSync } from '../src/stape/sync.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const EMAIL = 'persona@ejemplo.com';
const scan = vi.mocked(scanGtmContainers);
const accept: ElicitResult = { action: 'accept', content: { confirmo: true } };

/** Sin respuesta, el cliente no admite diálogos. */
async function connect(answer?: ElicitResult) {
  const client = new Client(
    { name: 'prueba', version: '1' },
    { capabilities: answer ? { elicitation: { form: {} } } : {} }
  );
  const questions: string[] = [];
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      questions.push(params.message);
      return answer;
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>, options?: Parameters<Client['callTool']>[2]) => {
    const result = await client.callTool({ name, arguments: args }, undefined, options);
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { error: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  };
  return { call, questions };
}

let container: FakeContainer;
beforeEach(async () => {
  vi.clearAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue(EMAIL);
  container = await registerTestProperty('sitio');
});

function publishSdk(): void {
  const html = buildTrackingSdkTagHtml({
    url: 'https://cdn.jsdelivr.net/npm/x@1.0.0/tracking-sdk.min.js',
    integrity: 'sha384-x',
  });
  container.addTag({ name: 'SDK', type: 'html', parameter: [{ type: 'template', key: 'html', value: html }] });
  container.publishWorkspace();
}

const refusals: Array<[string, ElicitResult | undefined]> = [
  ['el cliente no admite diálogos', undefined],
  ['la persona cancela', { action: 'cancel' }],
];

describe('estilos de etiquetado', () => {
  it.each(refusals)('con los roles confirmados no cambia nada si %s', async (_name, answer) => {
    await setContainerRole('sitio', { roles: ['builder'] }, EMAIL);
    const before = await getProperty('sitio');
    const { call } = await connect(answer);
    expect(
      (await call('gtm_update_property', { propertyAlias: 'sitio', taggingStyles: ['native'], description: 'otra' }))
        .error
    ).toBe(true);
    expect(await getProperty('sitio')).toEqual(before);
  });

  it('la dirección nueva y los estilos se confirman en un solo diálogo', async () => {
    await setContainerRole('sitio', { roles: ['builder'] }, EMAIL);
    const { call, questions } = await connect(accept);
    const { error } = await call('gtm_update_property', {
      propertyAlias: 'sitio',
      baseUrl: 'https://otro-sitio.test/',
      taggingStyles: ['native'],
    });
    expect(questions).toEqual([expect.stringMatching(/otro-sitio\.test[\s\S]*Estilos nuevos: tags nativos/)]);
    expect(error).toBe(false);
  });

  it('la persona ve los estilos de hoy y los nuevos, y el resultado avisa del SDK que sigue publicado', async () => {
    publishSdk();
    await setContainerRole('sitio', { roles: ['builder'] }, EMAIL);
    const { call, questions } = await connect(accept);
    const { data } = await call('gtm_update_property', { propertyAlias: 'sitio', taggingStyles: ['native'] });
    expect(questions).toEqual([expect.stringMatching(/Estilos de hoy: SDK de tracking\nEstilos nuevos: tags nativos/)]);
    expect(data).toMatchObject({
      taggingStyles: ['native'],
      warnings: [expect.stringMatching(/sigue cargando el SDK/)],
    });
  });

  it('no pregunta si los estilos no cambian o los roles no están confirmados', async () => {
    const { call, questions } = await connect(accept);
    expect(
      (await call('gtm_update_property', { propertyAlias: 'sitio', taggingStyles: ['native'] })).data.warnings
    ).toEqual([]);
    await setContainerRole('sitio', { roles: ['builder'] }, EMAIL);
    expect(
      (await call('gtm_update_property', { propertyAlias: 'sitio', taggingStyles: ['native'], description: 'x' })).error
    ).toBe(false);
    expect(questions).toEqual([]);
  });
});

describe('confirmar roles', () => {
  it('avisa si el contenedor deja de ser constructor con el SDK publicado, y guarda igual', async () => {
    publishSdk();
    const { call } = await connect(accept);
    expect(
      (await call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'] }] })).data
        .warnings
    ).toEqual([]);
    expect(
      (await call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['tracking'] }] }))
        .data.warnings
    ).toEqual([expect.stringMatching(/distribuidor/)]);
    expect((await getContainerRole('sitio')).roles).toEqual(['tracking']);
  });

  it('el diálogo muestra los estilos que se van a guardar aunque no sea constructor', async () => {
    const { call, questions } = await connect(accept);
    await call('gtm_confirm_container_roles', {
      containers: [{ propertyAlias: 'sitio', roles: ['tracking'], taggingStyles: ['native'] }],
    });
    expect(questions[0]).toContain('Estilos: tags nativos');
  });
});

describe('olvidar una propiedad', () => {
  it.each(refusals)('no borra nada si %s', async (_name, answer) => {
    const { call } = await connect(answer);
    expect((await call('gtm_remove_property', { propertyAlias: 'sitio', forget: true })).error).toBe(true);
    expect(await getProperty('sitio')).toMatchObject({ disconnected: false });
  });

  it('dice qué se borra y que el contenedor no cambia; quitarla sin olvidar no pregunta', async () => {
    const { call, questions } = await connect(accept);
    expect((await call('gtm_remove_property', { propertyAlias: 'sitio' })).data).toEqual({
      removed: 'sitio',
      notesKept: true,
    });
    expect(questions).toEqual([]);
    expect((await call('gtm_remove_property', { propertyAlias: 'sitio', forget: true })).data).toEqual({
      removed: 'sitio',
      notesKept: false,
    });
    expect(questions[0]).toMatch(/Se borran[\s\S]*no cambia/);
    await expect(getProperty('sitio')).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
  });
});

describe('detectar contenedores', () => {
  const args = { client: 'Cliente', urls: ['https://sitio.test/'] };

  it('informa el progreso', async () => {
    scan.mockImplementation(async (_urls, options) => {
      options?.operation?.progress?.(0, 1, 'Revisando /');
      return [];
    });
    const messages: Array<string | undefined> = [];
    const { call } = await connect();
    await call('gtm_detect_container_roles', args, { onprogress: ({ message }) => messages.push(message) });
    expect(messages).toContain('Revisando /');
  });

  it('cancelarla cierra el navegador', async () => {
    const close = vi.fn(async () => undefined);
    let finish!: () => void;
    scan.mockImplementation(async () => {
      pendingBrowsers.set({ close, contexts: () => [] } as never, Date.now());
      await new Promise<void>((resolve) => (finish = resolve));
      return [];
    });
    const stop = new AbortController();
    const { call } = await connect();
    const run = call('gtm_detect_container_roles', args, { signal: stop.signal });
    run.catch(() => undefined);
    await vi.waitFor(() => expect(scan).toHaveBeenCalled());
    stop.abort();
    await expect(run).rejects.toThrow();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    finish();
  });
});

describe('registrar varios contenedores', () => {
  const seen = () => {
    const second = fakeGtm.addContainer();
    const third = fakeGtm.addContainer();
    vi.spyOn(googleSync, 'snapshot').mockResolvedValue({
      syncedAt: '2026-12-28T00:00:00.000Z',
      gtm: [
        {
          accountId: '100',
          name: 'Cuenta',
          containers: [second, third].map((item) => ({
            containerId: item.containerId,
            publicId: item.publicId,
            name: item.name,
          })),
        },
      ],
      ga4: [],
    });
    const row = (alias: string, item: FakeContainer) => ({
      alias,
      accountId: item.accountId,
      containerId: item.containerId,
      baseUrl: `https://${alias}.tienda.test`,
    });
    return { second: row('blog', second), third: row('ayuda', third) };
  };

  it('los registra todos con una sola llamada y sin diálogos', async () => {
    const { second, third } = seen();
    const { call, questions } = await connect(accept);
    const { data } = await call('gtm_register_property', { client: 'Cliente', properties: [second, third] });
    expect(data.properties.map((item: { alias: string }) => item.alias)).toEqual(['blog', 'ayuda']);
    expect(questions).toEqual([]);
  });

  it('si uno no es válido, no registra ninguno', async () => {
    const { second, third } = seen();
    const { call } = await connect(accept);
    for (const bad of [{ ...third, containerId: '999' }, { ...third, alias: 'sitio' }, second]) {
      expect((await call('gtm_register_property', { client: 'Cliente', properties: [second, bad] })).error).toBe(true);
    }
    await expect(getProperty('blog')).rejects.toThrow('no está registrada');
  });
});
