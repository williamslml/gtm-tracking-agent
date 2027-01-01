import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GtmClient } from '../src/gtm/client.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

const { createServer } = await import('../src/mcp/server.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connections } = await import('../src/stape/connection.js');
const { AppError } = await import('../src/lib/errors.js');
const { getContainerRole } = await import('../src/gtm/container-roles.js');
const { getTagPlacementPolicy } = await import('../src/gtm/tag-placement-policy.js');

type Answer = (message: string) => ElicitResult | Promise<ElicitResult>;
const accept: Answer = () => ({
  action: 'accept',
  content: { confirmo: true, nota: 'Lo revisé con la vista previa de GTM.' },
});

async function connect(answer?: Answer) {
  const { server } = createServer();
  const client = new Client(
    { name: 'prueba', version: '1' },
    { capabilities: answer ? { elicitation: { form: {}, url: {} } } : {} }
  );
  const questions: string[] = [];
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      questions.push(params.message);
      return answer(params.message);
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>, options?: Parameters<Client['callTool']>[2]) => {
    const result = await client.callTool({ name, arguments: args }, undefined, options);
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { error: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  };
  return { client, call, questions };
}

let email = 'persona@empresa.test';
beforeEach(() => {
  fakeGtm.reset();
  email = 'persona@empresa.test';
  vi.spyOn(connections, 'requireGtmEmail').mockImplementation(async () => email);
});

const variable = (name: string) => ({
  propertyAlias: 'sitio',
  workspaceId: '1',
  config: { name, type: 'v', parameter: [{ type: 'template', key: 'name', value: `event_data.${name}` }] },
});

describe('primera escritura', () => {
  it('pide confirmar cuenta y contenedor una vez, y de nuevo si cambia la cuenta de Google', async () => {
    const container = await registerTestProperty();
    const { call, questions } = await connect(accept);

    expect(await call('gtm_create_variable', variable('plan'))).toMatchObject({
      error: false,
      text: expect.any(String),
    });
    expect((await call('gtm_create_variable', variable('plan dos'))).error).toBe(false);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(container.publicId);
    expect(questions[0]).toContain(email);

    email = 'otra@empresa.test';
    await call('gtm_create_variable', variable('plan tres'));
    expect(questions).toHaveLength(2);
  });

  it.each<[string, Answer | undefined]>([
    ['la persona cancela', () => ({ action: 'cancel' })],
    ['la persona rechaza', () => ({ action: 'decline' })],
    ['el cliente no admite diálogos', undefined],
  ])('no escribe si %s', async (_case, answer) => {
    const container = await registerTestProperty();
    const { call } = await connect(answer);
    expect((await call('gtm_create_variable', variable('plan'))).error).toBe(true);
    expect(container.workspace().variable).toEqual([]);
  });
});

it('fuera de publicar y borrar, aceptar el diálogo basta: no lleva casilla', async () => {
  const container = await registerTestProperty();
  const { call, questions } = await connect(() => ({ action: 'accept', content: {} }));
  expect((await call('gtm_create_variable', variable('plan'))).error).toBe(false);
  expect(questions).toEqual([expect.stringMatching(/^¿Permitir que el plugin modifique el workspace\?/)]);
  expect(container.workspace().variable).toHaveLength(1);
});

describe('diálogos que no se reemplazan con un parámetro', () => {
  const split = { mode: 'split_by_type', pairs: [{ customHtmlProperty: 'sitio', listenerProperty: 'envio' }] };
  const cases: Array<[string, Record<string, unknown>]> = [
    ['gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'] }] }],
    ['gtm_set_tag_placement_policy', split],
  ];
  const register = async () => {
    await registerTestProperty('sitio');
    return registerTestProperty('envio');
  };
  const expectUntouched = async () => {
    expect((await getContainerRole('sitio')).confirmed).toBe(false);
    expect((await getTagPlacementPolicy()).mode).toBe('independent');
  };

  it.each(cases)('%s no guarda nada sin la respuesta de la persona', async (name, args) => {
    await register();
    for (const answer of [undefined, () => ({ action: 'cancel' }) as const]) {
      const { call } = await connect(answer);
      expect((await call(name, args)).error).toBe(true);
      await expectUntouched();
    }
  });

  it.each(cases)('%s no acepta un parámetro que dé la respuesta', async (name, args) => {
    await register();
    const { call, questions } = await connect(accept);
    expect((await call(name, { ...args, confirmed: true })).error).toBe(true);
    expect(questions).toEqual([]);
    await expectUntouched();
  });

  it('separar por tipo muestra el contenedor y el alcance que se van a confirmar', async () => {
    const sender = await register();
    const { call, questions } = await connect(accept);
    expect((await call('gtm_set_tag_placement_policy', split)).error).toBe(false);
    expect(questions[0]).toContain(sender.publicId);
    expect(questions[0]).toContain('Alcance:');
    expect((await getContainerRole('sitio')).confirmed).toBe(true);
    expect((await call('gtm_set_tag_placement_policy', { mode: 'independent' })).error).toBe(false);
    expect(questions[1]).toContain('Los roles no cambian');
  });
});

describe('respuestas', () => {
  it('un error inesperado no muestra detalles internos', async () => {
    await registerTestProperty();
    vi.spyOn(connections, 'requireGtmEmail').mockRejectedValue(new Error('token=ya29.secreto en C:\\ruta'));
    const { call } = await connect(accept);
    const { error, text } = await call('gtm_create_variable', variable('plan'));
    expect(error).toBe(true);
    expect(text).not.toMatch(/ya29|ruta/);
  });

  it('un error previsto dice qué pasó', async () => {
    await registerTestProperty();
    vi.spyOn(connections, 'requireGtmEmail').mockRejectedValue(
      new AppError('CONFIG_ERROR', 'Conecta Google Tag Manager.')
    );
    const { call } = await connect(accept);
    expect((await call('gtm_create_variable', variable('plan'))).text).toBe('Conecta Google Tag Manager.');
  });

  it('rechaza parámetros mal formados antes de llamar a GTM', async () => {
    await registerTestProperty();
    const before = fakeGtm.calls.length;
    const { call } = await connect(accept);
    expect((await call('gtm_get_workspace_status', { propertyAlias: 'sitio', workspaceId: '1/../../2' })).error).toBe(
      true
    );
    expect(fakeGtm.calls.length).toBe(before);
  });

  it('si GTM no confirma lo creado, pide mirar antes de repetir, sin nombres internos', async () => {
    await registerTestProperty();
    vi.spyOn(GtmClient.prototype, 'createVariable').mockResolvedValueOnce({ name: 'plan' });
    const { call } = await connect(accept);
    const { error, text } = await call('gtm_create_variable', variable('plan'));
    expect(error).toBe(true);
    expect(text).toMatch(/no confirmó si creó la variable.*antes de volver a intentarlo/);
    expect(text).not.toContain('variableId');
  });

  it('una clave que no existe se rechaza también dentro de un objeto, y en español', async () => {
    const container = await registerTestProperty();
    const { call } = await connect(accept);
    const { config } = variable('plan');
    const { parameter, ...rest } = config;
    for (const wrong of [
      { ...rest, parameters: parameter },
      { ...config, parameter: [{ ...parameter[0], valor: 'x' }] },
    ]) {
      const { error, text } = await call('gtm_create_variable', { ...variable('plan'), config: wrong });
      expect(error).toBe(true);
      expect(text).toMatch(/Llave desconocida: \\?"(parameters|valor)/);
    }
    const wrongType = await call('gtm_create_variable', { ...variable('plan'), workspaceId: 1 });
    expect(wrongType.text).toMatch(/se esperaba texto, recibido número/);
    expect(container.workspace().variable).toEqual([]);
  });

  it('todo cliente que se puede registrar se puede usar en las demás herramientas', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const limits = tools.flatMap(({ name, inputSchema }) => {
      const field = inputSchema.properties?.client as { maxLength?: number } | undefined;
      return field ? [[name, field.maxLength]] : [];
    });
    expect(limits.length).toBeGreaterThan(5);
    expect(limits.filter(([, max]) => max !== 80)).toEqual([]);
  });

  it('ningún parámetro acepta claves desconocidas, salvo los que pasan libres a propósito', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const open: string[] = [];
    const visit = (schema: unknown, path: string): void => {
      if (schema === null || typeof schema !== 'object') return;
      const { type, additionalProperties } = schema as { type?: unknown; additionalProperties?: unknown };
      if (type === 'object' && additionalProperties !== false) open.push(path);
      for (const [key, value] of Object.entries(schema)) visit(value, `${path}.${key}`);
    };
    for (const tool of tools) visit(tool.inputSchema, tool.name);
    const free =
      /eventConfig$|\.params$|parameterDescriptions$|parameters$|parameterValues$|parametersSchema$|containerConfigs$/;
    expect(open.filter((path) => !free.test(path))).toEqual([]);
  });

  it('un resultado enorme se guarda completo en un archivo', async () => {
    const container = await registerTestProperty();
    for (let index = 0; index < 200; index++)
      container.addVariable({ name: `variable ${index} ${'x'.repeat(400)}`, type: 'v' });
    const { call } = await connect();
    const { text, data } = await call('gtm_list_workspace_elements', {
      propertyAlias: 'sitio',
      workspaceId: '1',
      limit: 200,
    });
    expect(text.length).toBeLessThan(60_001);
    expect(data.tooLong).toBe(true);
    expect(existsSync(data.file)).toBe(true);
    expect(readFileSync(data.file, 'utf8')).toContain('variable 199');
  });

  it('cancelar mientras se espera a la persona no escribe', async () => {
    const container = await registerTestProperty();
    const stop = new AbortController();
    const { call } = await connect(async () => {
      stop.abort();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { action: 'accept', content: { confirmo: true } };
    });
    await expect(call('gtm_create_variable', variable('plan'), { signal: stop.signal })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(container.workspace().variable).toEqual([]);
  });

  it('dos escrituras a la vez preguntan una vez, y cancelar vale para las dos', async () => {
    const container = await registerTestProperty();
    let answer: Answer = () => ({ action: 'decline' });
    const slow: Answer = async (message) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer(message);
    };
    const { call, questions } = await connect(slow);
    const both = () =>
      Promise.all([call('gtm_create_variable', variable('uno')), call('gtm_create_variable', variable('dos'))]);
    expect((await both()).map((item) => item.error)).toEqual([true, true]);
    expect(questions).toHaveLength(1);
    expect(container.workspace().variable).toEqual([]);

    answer = accept;
    expect((await both()).map((item) => item.error)).toEqual([false, false]);
    expect(questions).toHaveLength(2);
  });

  it('si se cancela la llamada que preguntaba, la otra pregunta por su cuenta', async () => {
    const container = await registerTestProperty();
    const stop = new AbortController();
    let asked = 0;
    const { call } = await connect(async (message) => {
      if (++asked > 1) return accept(message);
      stop.abort();
      return new Promise(() => undefined);
    });
    const first = call('gtm_create_variable', variable('uno'), { signal: stop.signal });
    const second = call('gtm_create_variable', variable('dos'));
    await expect(first).rejects.toThrow();
    expect((await second).error).toBe(false);
    expect(container.workspace().variable.map((item) => item.name)).toEqual(['dos']);
  });

  it.each([
    [{ action: 'cancel' }, /cerró la pregunta sin responder.*no se hizo nada/],
    [{ action: 'decline' }, /no lo confirmó, así que no se hizo nada/],
  ] as Array<[ElicitResult, RegExp]>)('dice por qué no siguió: %j', async (answer, reason) => {
    await registerTestProperty();
    const { call } = await connect(() => answer);
    expect((await call('gtm_create_variable', variable('plan'))).text).toMatch(reason);
  });

  it('el código de la vista previa nunca llega al modelo, tampoco dentro de una dirección codificada', async () => {
    const container = await registerTestProperty();
    container.addVariable({
      name: 'https://x.test/?u=https%3A%2F%2Fy.test%3Fgtm_auth%3Dcodigo%2Den%26gtm_preview%3D1&gtm_auth=otro-codigo',
      type: 'v',
    });
    const { call } = await connect();
    const { text } = await call('gtm_list_workspace_elements', { propertyAlias: 'sitio', workspaceId: '1' });
    expect(text).toContain('gtm_auth%3D[oculto]%26gtm_preview%3D1&gtm_auth=[oculto]');
    expect(text).not.toMatch(/codigo/);
  });

  it('el código de la vista previa nunca llega al modelo', async () => {
    const container = await registerTestProperty();
    container.addVersion({ containerVersionId: '1' });
    const { call } = await connect();
    const { data, text } = await call('gtm_bind_qa_environment', { propertyAlias: 'sitio', containerVersionId: '1' });
    expect(text).not.toContain('codigo-de-prueba');
    expect(data.authorizationCode).toMatch(/^ref-/);
  });
});

describe('carpeta de notas', () => {
  it('copia lo que ya había a una carpeta con tildes, sin preguntar', async () => {
    const folder = join(process.env.GTM_AGENT_DATA_DIR!, 'Mi unidad', 'Medición ñ');
    mkdirSync(join(folder, '..'), { recursive: true });
    const { call, questions } = await connect(accept);
    await call('gtm_save_knowledge_event', { name: 'pedir_cotizacion', description: 'Cuando pide una cotización.' });
    const { error, text } = await call('gtm_set_notes_folder', { folder });
    expect(text).not.toMatch(/error/i);
    expect(error).toBe(false);
    expect(questions).toEqual([]);
    expect(readFileSync(join(folder, 'glossary.md'), 'utf8')).toContain('pedir_cotizacion');
    expect((await call('gtm_get_knowledge', { search: 'pedir_cotizacion' })).data.events).toHaveLength(1);
  });

  const previous = () => {
    const parent = join(process.env.GTM_AGENT_DATA_DIR!, 'Mi unidad');
    mkdirSync(join(parent, 'GTM Tracking Agent'), { recursive: true });
    writeFileSync(join(parent, 'GTM Tracking Agent', 'glossary.md'), 'vocabulario del equipo');
    return { parent, old: join(parent, 'GTM Tracking Agent'), next: join(parent, 'workspace-gtm-tracking') };
  };

  it('renombra la carpeta anterior solo si la persona lo confirma, sin perder nada', async () => {
    const { old, next } = previous();
    const declined = await connect(() => ({ action: 'cancel' }));
    expect((await declined.call('gtm_set_notes_folder', { folder: next })).error).toBe(true);
    expect(existsSync(next)).toBe(false);
    expect((await (await connect()).call('gtm_set_notes_folder', { folder: next })).error).toBe(true);
    expect(existsSync(old)).toBe(true);

    const { call, questions } = await connect(accept);
    expect((await call('gtm_set_notes_folder', { folder: next })).error).toBe(false);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('otros equipos');
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(join(next, 'glossary.md'), 'utf8')).toBe('vocabulario del equipo');
  });

  it('la carpeta anterior se puede seguir usando sin renombrarla', async () => {
    const { old } = previous();
    const { call, questions } = await connect(accept);
    expect((await call('gtm_set_notes_folder', { folder: old })).error).toBe(false);
    expect(questions).toEqual([]);
    expect(existsSync(old)).toBe(true);
  });

  it('con las dos se detiene y no elige', async () => {
    const { old, next } = previous();
    mkdirSync(next);
    const { call, questions } = await connect(accept);
    for (const folder of [old, next]) {
      const { error, text } = await call('gtm_set_notes_folder', { folder });
      expect(error).toBe(true);
      expect(text).toContain('las dos');
    }
    expect(questions).toEqual([]);
    expect(readFileSync(join(old, 'glossary.md'), 'utf8')).toBe('vocabulario del equipo');
  });
});
