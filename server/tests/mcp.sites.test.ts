/** El navegador solo abre sin preguntar los sitios de las propiedades registradas. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/page-observer.js', () => ({ observePage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/lib/ssrf-guard.js', async (original) => ({ ...(await original<object>()), assertPublicHttpUrl: vi.fn(async () => undefined) }));

vi.mock('../src/gtm/container-detection.js', async (original) => ({ ...(await original<object>()), detectContainerRoles: vi.fn(async () => ({ containers: [] })) }));
vi.mock('../src/browser/sdk-check.js', () => ({ checkSdkInBrowser: vi.fn() }));

const { createServer } = await import('../src/mcp/server.js');
const { detectContainerRoles } = await import('../src/gtm/container-detection.js');
const { checkSdkInBrowser } = await import('../src/browser/sdk-check.js');
const { readState, updateState } = await import('../src/store/state.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { observePage } = await import('../src/browser/page-observer.js');
const { connections } = await import('../src/stape/connection.js');
const { getProperty, updateProperty } = await import('../src/gtm/property-registry.js');

const accept: ElicitResult = { action: 'accept', content: { confirmo: true } };

async function connect(answer: ElicitResult | null = accept) {
  const { server } = createServer();
  const client = new Client({ name: 'prueba', version: '1' }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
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
    const result = await client.callTool({ name: 'browser_observe_page', arguments: { baseUrl, ...(interactions ? { interactions } : {}) } });
    return { error: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
  };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).isError === true;
  return { observe, call, questions };
}

beforeEach(async () => {
  vi.mocked(observePage).mockClear();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
  await registerTestProperty('sitio');
  await updateProperty('sitio', { baseUrl: 'https://www.tienda.test/inicio' });
});

/** Otra persona del equipo agrega un sitio en las notas compartidas: aquí no pasa por ninguna herramienta. */
async function addedByOthers(alias = 'ajeno', baseUrl = 'https://equipo.test/') {
  // Este equipo ya tiene anotado en qué sitios confió.
  updateState((state) => void (state.trustedHosts ??= ['tienda.test']));
  await registerTestProperty(alias, { baseUrl });
}

describe('sitios de las notas compartidas', () => {
  it('uno que agregó otra persona se pregunta una vez y queda confirmado en este equipo', async () => {
    await addedByOthers();
    const first = await connect();
    expect((await first.observe('https://equipo.test/a')).error).toBe(false);
    expect(first.questions).toHaveLength(1);
    expect(first.questions[0]).toContain('notas');
    const later = await connect();
    await later.observe('https://equipo.test/b');
    expect(later.questions).toEqual([]);
    expect(readState().trustedHosts).toContain('equipo.test');
  });

  it.each<[string, ElicitResult | null]>([
    ['cancela', { action: 'cancel' }],
    ['no puede responder', null],
  ])('no se abre ni se anota si la persona %s', async (_case, answer) => {
    await addedByOthers();
    const { observe } = await connect(answer);
    expect((await observe('https://equipo.test/')).error).toBe(true);
    expect(observePage).not.toHaveBeenCalled();
    expect(readState().trustedHosts).not.toContain('equipo.test');
  });

  it('registrar aquí una propiedad que ya estaba en las notas también lo pregunta', async () => {
    await addedByOthers();
    const { accountId, containerId } = await getProperty('ajeno');
    const { call, questions } = await connect({ action: 'cancel' });
    const properties = [{ alias: 'ajeno', accountId, containerId, baseUrl: 'https://equipo.test/' }];
    expect(await call('gtm_register_property', { client: 'Cliente', properties })).toBe(true);
    expect(questions[0]).toContain('equipo.test');
    expect(readState().trustedHosts).not.toContain('equipo.test');
  });

  it('tampoco por la herramienta que solo recibe la propiedad', async () => {
    await addedByOthers();
    vi.mocked(detectContainerRoles).mockClear();
    const { call, questions } = await connect({ action: 'cancel' });
    await call('gtm_audit_container', { propertyAlias: 'ajeno', scope: 'all' });
    expect(questions[0]).toContain('equipo.test');
    expect(detectContainerRoles).not.toHaveBeenCalled();
    expect(await call('gtm_check_tracking_sdk', { propertyAlias: 'ajeno' })).toBe(true);
    expect(checkSdkInBrowser).not.toHaveBeenCalled();
  });

  it('quien actualiza el plugin no vuelve a confirmar los que ya tenía', async () => {
    await registerTestProperty('vieja', { baseUrl: 'https://vieja.test/' });
    updateState((state) => void (state.trustedHosts = null));
    const { observe, questions } = await connect();
    await observe('https://vieja.test/');
    await observe('https://tienda.test/');
    expect(questions).toEqual([]);
    expect(readState().trustedHosts).toEqual(expect.arrayContaining(['vieja.test', 'tienda.test']));
  });

  it('un equipo sin historial no confía en nada de lo que ya está en las notas', () => {
    process.env.GTM_AGENT_DATA_DIR = `${process.env.GTM_AGENT_DATA_DIR}-nuevo`;
    expect(readState().trustedHosts).toEqual([]);
  });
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

  it.each(['https://mala.test/x', 'https:mala.test/x', 'https:/mala.test/x', 'https:\\\\mala.test/x'])('un goto a %s también pide permiso', async (url) => {
    const { observe, questions } = await connect({ action: 'cancel' });
    expect((await observe('https://tienda.test/', [{ type: 'goto', url }])).error).toBe(true);
    expect(questions[0]).toContain('mala.test');
    expect(observePage).not.toHaveBeenCalled();
  });

  it('el diálogo pone el sitio real delante, aunque la dirección lo esconda', async () => {
    const { observe, questions } = await connect();
    await observe(`https://mala.test/${'a'.repeat(400)}`);
    expect(questions[0]).toContain('mala.test: https://mala.test/');
    expect((await observe(`https://tienda.test%2F${'a'.repeat(400)}@otra.test/`)).error).toBe(true);
    expect(questions).toHaveLength(1);
  });

  it('volver a registrar una propiedad quitada con su misma dirección no pregunta', async () => {
    const { call, questions } = await connect();
    const { accountId, containerId } = await getProperty('sitio');
    await call('gtm_remove_property', { propertyAlias: 'sitio' });
    const again = { client: 'Cliente', properties: [{ alias: 'sitio', accountId, containerId, baseUrl: 'https://www.tienda.test/inicio' }] };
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
    await call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'], scope: { type: 'routes', host: 'nueva.test', routes } }] });
    expect(questions[0]).toContain('El navegador del plugin abrirá sin preguntar: nueva.test');
    await call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'], scope: { type: 'domain', host: 'test' } }] });
    await observe('https://mala.test/');
    expect(questions.at(-1)).toContain('mala.test');
  });

  it('un nombre que solo termina igual no cuenta, y sin diálogo no se abre', async () => {
    const { observe } = await connect(null);
    expect((await observe('https://notienda.test/')).error).toBe(true);
    expect(observePage).not.toHaveBeenCalled();
  });
});
