/** El navegador solo abre sin preguntar los sitios de las propiedades registradas. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/page-observer.js', () => ({ observePage: vi.fn(async () => ({ ok: true })) }));
vi.mock('../src/lib/ssrf-guard.js', async (original) => ({ ...(await original<object>()), assertPublicHttpUrl: vi.fn(async () => undefined) }));

const { createServer } = await import('../src/mcp/server.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { observePage } = await import('../src/browser/page-observer.js');
const { updateProperty } = await import('../src/gtm/property-registry.js');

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
  return { observe, questions };
}

beforeEach(async () => {
  vi.mocked(observePage).mockClear();
  fakeGtm.reset();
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

  it.each(['https://mala.test/x', '//mala.test/x'])('un goto a %s también pide permiso', async (url) => {
    const { observe, questions } = await connect({ action: 'cancel' });
    expect((await observe('https://tienda.test/', [{ type: 'goto', url }])).error).toBe(true);
    expect(questions[0]).toContain('mala.test');
    expect(observePage).not.toHaveBeenCalled();
  });

  it('un nombre que solo termina igual no cuenta, y sin diálogo no se abre', async () => {
    const { observe } = await connect(null);
    expect((await observe('https://notienda.test/')).error).toBe(true);
    expect(observePage).not.toHaveBeenCalled();
  });
});
