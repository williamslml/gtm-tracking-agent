/** El navegador solo abre sin preguntar los sitios de las propiedades registradas. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/page-observer.js', () => ({ observePage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/lib/ssrf-guard.js', async (original) => ({
  ...(await original<object>()),
  assertPublicHttpUrl: vi.fn(async () => undefined),
}));

const { createServer } = await import('../src/mcp/server.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { observePage } = await import('../src/browser/page-observer.js');
const { connections } = await import('../src/stape/connection.js');
const { getProperty, updateProperty } = await import('../src/gtm/property-registry.js');
const { clientPath } = await import('../src/store/notes.js');

const accept: ElicitResult = { action: 'accept', content: { confirmo: true } };

async function connect(answer: ElicitResult | null = accept) {
  const { server } = createServer();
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
  await Promise.all([server.connect(a), client.connect(b)]);
  const observe = async (baseUrl: string, interactions?: unknown[]) => {
    const result = await client.callTool({
      name: 'browser_observe_page',
      arguments: { baseUrl, ...(interactions ? { interactions } : {}) },
    });
    return { error: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
  };
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })).isError === true;
  return { observe, call, questions };
}

beforeEach(async () => {
  vi.mocked(observePage).mockClear();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
  await registerTestProperty('sitio');
  await updateProperty('sitio', { baseUrl: 'https://www.tienda.test/inicio' });
});

describe('direcciones que abre el navegador', () => {
  it('las de tus propiedades y sus subdominios se abren sin preguntar', async () => {
    const { observe, questions } = await connect();
    expect((await observe('https://tienda.test/carrito')).error).toBe(false);
    expect((await observe('https://pruebas.tienda.test/', [{ type: 'goto', url: '/pago' }])).error).toBe(false);
    expect(questions).toEqual([]);
  });

  it('otra dirección pide permiso con la dirección completa, y una vez por sitio', async () => {
    const { observe, questions } = await connect();
    await observe('https://otra.test/?d=secreto');
    await observe('https://otra.test/dos');
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('https://otra.test/?d=secreto');
  });

  it.each(['https://mala.test/x', 'https:mala.test/x', 'https:/mala.test/x', 'https:\\\\mala.test/x'])(
    'un goto a %s también pide permiso',
    async (url) => {
      const { observe, questions } = await connect({ action: 'cancel' });
      expect((await observe('https://tienda.test/', [{ type: 'goto', url }])).error).toBe(true);
      expect(questions[0]).toContain('mala.test');
      expect(observePage).not.toHaveBeenCalled();
    }
  );

  it('el diálogo pone el sitio real delante, aunque la dirección lo esconda', async () => {
    const { observe, questions } = await connect();
    await observe(`https://mala.test/${'a'.repeat(400)}`);
    expect(questions[0]).toContain('mala.test: https://mala.test/');
    expect((await observe(`https://tienda.test%2F${'a'.repeat(400)}@otra.test/`)).error).toBe(true);
    expect(questions).toHaveLength(1);
  });

  it('muestra todas las direcciones del mismo sitio y cuánto falta de una larga', async () => {
    const { observe, questions } = await connect();
    await observe('https://mala.test/uno', [
      { type: 'goto', url: `https://mala.test/?d=${'a'.repeat(400)}` },
      { type: 'goto', url: 'https://mala.test/uno' },
    ]);
    expect(questions[0]).toContain('mala.test: https://mala.test/uno\n');
    expect(questions[0]).toMatch(/mala\.test: https:\/\/mala\.test\/\?d=a+… \(faltan \d+ caracteres\)/);
    expect(questions[0]!.match(/mala\.test\/uno/g)).toHaveLength(1);
  });

  it('con muchas direcciones dice cuántas faltan y nombra todos los sitios', async () => {
    const { observe, questions } = await connect();
    const goto = (url: string) => ({ type: 'goto', url });
    await observe('https://mala.test/', [
      ...Array.from({ length: 11 }, (_, index) => goto(`https://mala.test/${index}`)),
      ...Array.from({ length: 11 }, (_, index) => goto(`https://otra${index}.test/`)),
    ]);
    expect(questions[0]!.split('\n').filter((line) => line.includes('https://'))).toHaveLength(10);
    expect(questions[0]).toContain('También: otra9.test, otra10.test');
    expect(questions[0]).toContain('Faltan 13 direcciones que no caben aquí.');
  });

  it('dos llamadas a la vez al mismo sitio preguntan una vez', async () => {
    const { observe, questions } = await connect();
    const results = await Promise.all([observe('https://otra.test/'), observe('https://otra.test/')]);
    expect(results.map((result) => result.error)).toEqual([false, false]);
    expect(questions).toHaveLength(1);
  });

  it.each(['cliente.github.io', 'cliente.com.pe', 'cliente.myshopify.com'])(
    'tener %s no abre lo de otros en el mismo servicio',
    async (host) => {
      const suffix = host.replace('cliente.', '');
      await updateProperty('sitio', { baseUrl: `https://${suffix}/` });
      const { observe, questions } = await connect();
      expect((await observe(`https://${suffix}/`)).error).toBe(false);
      expect(questions).toEqual([]);
      await observe(`https://ajeno.${suffix}/`);
      expect(questions).toHaveLength(1);
      await updateProperty('sitio', { baseUrl: `https://${host}/` });
      await observe(`https://pruebas.${host}/`);
      expect(questions).toHaveLength(1);
      await observe(`https://otro.${suffix}/`);
      expect(questions).toHaveLength(2);
    }
  );

  it('volver a registrar una propiedad quitada con su misma dirección no pregunta', async () => {
    const { call, questions } = await connect();
    const { accountId, containerId } = await getProperty('sitio');
    await call('gtm_remove_property', { propertyAlias: 'sitio' });
    const again = {
      client: 'Cliente',
      properties: [{ alias: 'sitio', accountId, containerId, baseUrl: 'https://www.tienda.test/inicio' }],
    };
    // Sin Google conectado no llega a guardar: lo que importa es que antes no haya preguntado.
    await call('gtm_register_property', again);
    expect(questions).toEqual([]);
  });

  it('cambiar la dirección de una propiedad a otro sitio pide permiso', async () => {
    const { call, questions } = await connect({ action: 'cancel' });
    expect(await call('gtm_update_property', { propertyAlias: 'sitio', baseUrl: 'https://mala.test/' })).toBe(true);
    expect(questions[0]).toContain('mala.test');
    expect(await getProperty('sitio')).toMatchObject({ baseUrl: 'https://www.tienda.test/inicio' });
  });

  it('un alcance con un sitio nuevo lo dice en el diálogo de roles, y un sufijo como «test» no abre todo', async () => {
    const { call, observe, questions } = await connect();
    const routes = [`/${'a'.repeat(280)}`];
    await call('gtm_confirm_container_roles', {
      containers: [
        { propertyAlias: 'sitio', roles: ['builder'], scope: { type: 'routes', host: 'nueva.test', routes } },
      ],
    });
    expect(questions[0]).toContain('El navegador del plugin abrirá sin preguntar: nueva.test y sus subdominios');
    await call('gtm_confirm_container_roles', {
      containers: [{ propertyAlias: 'sitio', roles: ['builder'], scope: { type: 'domain', host: 'test' } }],
    });
    await observe('https://mala.test/');
    expect(questions.at(-1)).toContain('mala.test');
  });

  it('un alcance cambiado a mano en las notas no cuenta hasta confirmarlo, y el diálogo lo muestra', async () => {
    const { call, observe, questions } = await connect();
    const confirm = () =>
      call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'] }] });
    await confirm();
    const file = clientPath((await getProperty('sitio')).client, 'containers.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/(\| Dominio \| )[^|]+/, '$1mala.test '));
    questions.length = 0;
    await observe('https://mala.test/?d=1');
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('mala.test');
    await confirm();
    expect(questions[1]).toContain('abrirá sin preguntar: mala.test');
  });

  it('una prueba guardada con un sitio ajeno vuelve a pedir permiso en otra sesión', async () => {
    const { registerPendingItem } = await import('../src/gtm/pending-items.js');
    const { specFor } = await import('./helpers/release.js');
    const { id } = await registerPendingItem(
      'sitio',
      '1',
      { entityType: 'tag', entityId: '9', entityName: 'GA4 x' },
      { ...specFor('x'), baseUrl: 'https://ajeno.test/' }
    );
    const { call, questions } = await connect({ action: 'decline' });
    expect(await call('gtm_run_qa', { propertyAlias: 'sitio', itemIds: [id] })).toBe(true);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('ajeno.test');
  });

  it('un nombre que solo termina igual no cuenta, y sin diálogo no se abre', async () => {
    const { observe } = await connect(null);
    expect((await observe('https://notienda.test/')).error).toBe(true);
    expect(observePage).not.toHaveBeenCalled();
  });
});
