/** Un solo diálogo para una lista: borrar, confirmar roles, cambiar un destino y la primera escritura. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/sdk-check.js', () => ({
  checkSdkInBrowser: vi.fn(async () => ({ passed: true, problem: null, loadedVersion: '9.9.9', detail: 'Cargado.' })),
}));

const { createServer } = await import('../src/mcp/server.js');
const { fakeGtm, registerTestProperty } = await import('./helpers/fake-gtm.js');
const { connections } = await import('../src/stape/connection.js');
const { addEvent, fingerprintOf } = await import('./helpers/release.js');
const { getPlatformConsents } = await import('../src/gtm/platform-consents.js');
const { getPendingItem, updatePendingItemQaResult } = await import('../src/gtm/pending-items.js');
const { isManagedEntity, recordAgentEntity } = await import('../src/gtm/attribution.js');
const { clientPath } = await import('../src/store/notes.js');
const { AppError } = await import('../src/lib/errors.js');
const { getContainerRole } = await import('../src/gtm/container-roles.js');
const { deleteElements } = await import('../src/mcp/tools/gtm-delete.tools.js');
const published = await import('../src/catalog/published.js');
const { gtm_pause_tag } = await import('../src/mcp/tools/gtm-write.tools.js');
const { confirmWrites, getProperty, GtmClient, isWriteConfirmed } = await import('../src/gtm/client.js');
const { setSdkReleaseForTests, sdkUrl } = await import('../src/config/sdk-release.js');
const { buildTrackingSdkTagHtml } = await import('../src/gtm/tracking-sdk-install.js');

const accept: ElicitResult = { action: 'accept', content: { confirmo: true } };

async function connect(answer: ElicitResult | null = accept, before?: () => Promise<void>) {
  const { server } = createServer();
  const client = new Client(
    { name: 'prueba', version: '1' },
    { capabilities: answer ? { elicitation: { form: {}, url: {} } } : {} }
  );
  const questions: string[] = [];
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      questions.push(params.message);
      await before?.();
      return answer;
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { error: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  };
  return { call, questions };
}

beforeEach(() => {
  vi.restoreAllMocks();
  fakeGtm.reset();
  vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('persona@empresa.test');
});

const setup = async () => {
  const container = await registerTestProperty('sitio');
  const { tagId, triggerId } = await addEvent(container, 'compra');
  const workspaceId = container.workspace().workspaceId;
  const element = (type: string, id: string) => ({ propertyAlias: 'sitio', workspaceId, type, id });
  return { container, tagId, triggerId, element };
};

describe('borrar una lista', () => {
  it('un solo diálogo con la lista, en orden, y el permiso de la primera escritura', async () => {
    const { container, tagId, triggerId, element } = await setup();
    const { call, questions } = await connect();
    const { data } = await call('gtm_delete_elements', {
      elements: [element('trigger', triggerId), element('tag', tagId)],
    });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('GA4 compra');
    expect(questions[0]).toContain('Evento compra');
    expect(questions[0]).toMatch(/primer cambio[\s\S]*GTM-[\s\S]*Cuenta de GTM[\s\S]*persona@empresa\.test/);
    expect(isWriteConfirmed(await getProperty('sitio'), 'persona@empresa.test')).toBe(true);
    expect(data.deleted.map((item: { type: string }) => item.type)).toEqual(['tag', 'trigger']);
    expect(container.workspace().tag).toEqual([]);
    expect(container.workspace().trigger).toEqual([]);
  });

  it('lo que se usa fuera de la lista no se borra y el diálogo lo dice', async () => {
    const { container, triggerId, element } = await setup();
    const other = await addEvent(container, 'registro');
    const { call, questions } = await connect();
    const { data } = await call('gtm_delete_elements', {
      elements: [element('trigger', triggerId), element('tag', other.tagId)],
    });
    expect(questions[0]).toMatch(/No se borran:[\s\S]*Evento compra[\s\S]*depende/);
    expect(data.excluded).toHaveLength(1);
    expect(container.workspace().trigger.map((item) => item.triggerId)).toContain(triggerId);
  });

  it.each<[string, ElicitResult | null]>([
    ['cancela', { action: 'cancel' }],
    ['no marca la casilla', { action: 'accept', content: { confirmo: false } }],
    ['responde sin contenido', { action: 'accept' }],
    ['no hay diálogo', null],
  ])('no borra nada ni guarda el permiso si la persona %s', async (_case, answer) => {
    const { container, tagId, element } = await setup();
    const { call } = await connect(answer);
    expect((await call('gtm_delete_elements', { elements: [element('tag', tagId)] })).error).toBe(true);
    expect(container.workspace().tag).toHaveLength(1);
    expect(isWriteConfirmed(await getProperty('sitio'), 'persona@empresa.test')).toBe(false);
  });
});

describe('roles de varios contenedores', () => {
  const containers = [
    { propertyAlias: 'sitio', roles: ['builder'] },
    { propertyAlias: 'otra', roles: ['tracking'], receivesFrom: ['sitio'] },
  ];
  const register = async () => {
    await registerTestProperty('sitio');
    await registerTestProperty('otra');
  };

  it('un solo diálogo, y el distribuidor recibe de un constructor de la misma lista', async () => {
    await register();
    const { call, questions } = await connect();
    const { error } = await call('gtm_confirm_container_roles', { containers });
    expect(error).toBe(false);
    expect(questions).toHaveLength(1);
    expect((await getContainerRole('otra')).receivesFrom).toEqual(['sitio']);
    expect((await getContainerRole('sitio')).confirmed).toBe(true);
  });

  it('si uno no es válido, no pregunta ni guarda ninguno', async () => {
    await register();
    const { call, questions } = await connect();
    const bad = [containers[0], { propertyAlias: 'otra', roles: ['builder'], receivesFrom: ['sitio'] }];
    expect((await call('gtm_confirm_container_roles', { containers: bad })).error).toBe(true);
    expect(questions).toEqual([]);
    expect((await getContainerRole('sitio')).confirmed).toBe(false);
  });
});

describe('los roles y la primera escritura', () => {
  const write = (call: Awaited<ReturnType<typeof connect>>['call']) =>
    call('gtm_get_or_create_active_workspace', { propertyAlias: 'sitio' });
  const confirm = (call: Awaited<ReturnType<typeof connect>>['call'], roles: string[] = ['builder']) =>
    call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles }] });
  const isConfirmed = async (email = 'persona@empresa.test') => isWriteConfirmed(await getProperty('sitio'), email);

  it('un solo diálogo, con la cuenta de GTM, la de Google y que se modificará el workspace', async () => {
    const container = await registerTestProperty('sitio');
    const { call, questions } = await connect();
    expect((await confirm(call)).error).toBe(false);
    expect(questions[0]).toContain(`Cuenta de GTM: ${container.accountId}`);
    expect(questions[0]).toContain('persona@empresa.test');
    expect(questions[0]).toMatch(/podrá modificar/);
    expect((await write(call)).error).toBe(false);
    expect(questions).toHaveLength(1);
  });

  it('un contenedor que el plugin no gestiona no confirma la escritura', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    await confirm(call, []);
    expect(questions[0]).not.toMatch(/podrá modificar/);
    expect(await isConfirmed()).toBe(false);
  });

  const editNote = async (change: (text: string) => string) => {
    const file = clientPath((await getProperty('sitio')).client, 'containers.md');
    writeFileSync(file, change(readFileSync(file, 'utf8')));
  };

  it.each([
    ['antes de confirmar', false],
    ['después de confirmar', true],
  ])('si la nota nombra otro contenedor %s, no pregunta ni escribe', async (_when, isLate) => {
    const container = await registerTestProperty('sitio');
    const { call, questions } = await connect();
    if (isLate) await write(call);
    const asked = questions.length;
    await editNote((text) => text.replace(container.publicId, 'GTM-OTRO99'));
    for (const result of [await write(call), await confirm(call)]) {
      expect(result.error).toBe(true);
      expect(result.text).toContain(container.publicId);
    }
    expect(questions).toHaveLength(asked);
  });

  it('si la nota pasa a otro contenedor, lo del anterior no se toma por propio', async () => {
    const container = await registerTestProperty('sitio');
    const { call, questions } = await connect();
    await confirm(call);
    await write(call);
    await recordAgentEntity('sitio', 'tag', '7');
    const other = fakeGtm.addContainer({ accountId: container.accountId, publicId: 'GTM-OTRO99' });
    await editNote((text) =>
      text
        .replace(container.publicId, other.publicId)
        .replace(`| ID interno | ${container.containerId} |`, `| ID interno | ${other.containerId} |`)
    );
    const asked = questions.length;
    expect((await confirm(call)).error).toBe(false);
    expect(questions).toHaveLength(asked + 1);
    expect(questions.at(-1)).toContain(other.publicId);
    expect((await getContainerRole('sitio')).confirmed).toBe(true);
    expect(isManagedEntity('sitio', 'tag', '7')).toBe(false);
    expect((await getProperty('sitio')).activeWorkspaceId).toBeNull();
  });

  it('cancelar no guarda el rol ni confirma la escritura', async () => {
    await registerTestProperty('sitio');
    const { call } = await connect({ action: 'cancel' });
    expect((await confirm(call)).error).toBe(true);
    expect((await getContainerRole('sitio')).confirmed).toBe(false);
    expect(await isConfirmed()).toBe(false);
  });

  it('si los roles dejan de ser válidos con el diálogo abierto, no confirma la escritura', async () => {
    await registerTestProperty('sitio');
    await registerTestProperty('otra');
    const first = await connect();
    let raced = false;
    const second = await connect(accept, async () => {
      if (raced) return;
      raced = true;
      await first.call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'otra', roles: ['builder'] }] });
    });
    expect((await confirm(second.call)).error).toBe(true);
    expect(await isConfirmed()).toBe(false);
  });

  it('con otra cuenta de Google se vuelve a pedir', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    await confirm(call);
    vi.spyOn(connections, 'requireGtmEmail').mockResolvedValue('otra@empresa.test');
    await write(call);
    expect(questions).toHaveLength(2);
    expect(questions[1]).toContain('otra@empresa.test');
  });
});

describe('aprobar a mano varias pruebas', () => {
  const note: ElicitResult = { action: 'accept', content: { confirmo: true, nota: 'Lo vi en la vista previa' } };
  const blocked = async (names: string[]) => {
    const container = await registerTestProperty('sitio');
    const events = [];
    for (const name of names) {
      const event = await addEvent(container, name);
      await updatePendingItemQaResult(
        event.itemId,
        'manual_required',
        { passed: false, reason: 'bloqueado' },
        fingerprintOf(container, event.tagId)
      );
      events.push(event);
    }
    return { container, events };
  };
  const approve = (call: Awaited<ReturnType<typeof connect>>['call'], itemIds: string[]) =>
    call('gtm_approve_blocked_qa', { propertyAlias: 'sitio', itemIds });
  const statusOf = async (itemId: string) => (await getPendingItem(itemId)).qaStatus;

  it('un diálogo describe cada prueba y deja fuera, con su motivo, lo que no se puede aprobar', async () => {
    const { container, events } = await blocked(['compra', 'registro']);
    const pending = await addEvent(container, 'contacto');
    const { call, questions } = await connect(note);
    const { data } = await approve(call, [events[0]!.itemId, events[1]!.itemId, pending.itemId, 'no-existe']);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/^¿Aprobar 2 pruebas que no se pudieron comprobar\?/);
    expect(questions[0]).toContain('«compra»');
    expect(questions[0]).toContain('«registro»');
    expect(questions[0]).toMatch(
      /Quedan fuera:[\s\S]*«contacto»: Solo se aprueba a mano un evento que el QA no pudo comprobar/
    );
    expect(data.approved.map((item: { itemId: string }) => item.itemId)).toEqual([
      events[0]!.itemId,
      events[1]!.itemId,
    ]);
    expect(data.excluded).toHaveLength(2);
    expect(await statusOf(events[0]!.itemId)).toBe('approved');
    expect(await statusOf(pending.itemId)).toBe('pending');
  });

  it('lo que se volvió a probar mientras se respondía no se aprueba: el diálogo mostraba otra cosa', async () => {
    const { container, events } = await blocked(['compra', 'registro']);
    const [changed, same] = events;
    const { call } = await connect(note, async () => {
      container
        .workspace()
        .tag.find((tag) => tag.tagId === changed!.tagId)!
        .parameter!.push({ type: 'template', key: 'extra', value: 'x' });
      await updatePendingItemQaResult(
        changed!.itemId,
        'manual_required',
        { passed: false, reason: 'bloqueado' },
        fingerprintOf(container, changed!.tagId)
      );
    });
    const { data } = await approve(call, [changed!.itemId, same!.itemId]);
    expect(data.approved.map((item: { itemId: string }) => item.itemId)).toEqual([same!.itemId]);
    expect(data.excluded[0].reason).toMatch(/cambió/);
    expect(await statusOf(changed!.itemId)).toBe('manual_required');
  });

  it('de una propiedad ajena no dice ni el nombre', async () => {
    const { events } = await blocked(['compra']);
    await registerTestProperty('otro');
    const { call } = await connect(note);
    const result = await call('gtm_approve_blocked_qa', { propertyAlias: 'otro', itemIds: [events[0]!.itemId] });
    expect(result.error).toBe(true);
    expect(result.text).not.toContain('compra');
  });

  it('si no queda ninguna, no hay diálogo', async () => {
    const { container } = await blocked([]);
    const pending = await addEvent(container, 'contacto');
    const { call, questions } = await connect(note);
    const result = await approve(call, [pending.itemId]);
    expect(result.error).toBe(true);
    expect(result.text).toContain('«contacto»');
    expect(questions).toEqual([]);
  });

  it('cancelar no aprueba ninguna', async () => {
    const { events } = await blocked(['compra', 'registro']);
    const { call } = await connect({ action: 'cancel' });
    expect(
      (
        await approve(
          call,
          events.map((event) => event.itemId)
        )
      ).error
    ).toBe(true);
    for (const { itemId } of events) expect(await statusOf(itemId)).toBe('manual_required');
  });

  it('lo que cambia con el diálogo abierto queda fuera y lo demás se aprueba', async () => {
    const { container, events } = await blocked(['compra', 'registro']);
    const { call } = await connect(note, async () => {
      container.workspace().tag.find((tag) => tag.tagId === events[0]!.tagId)!.name = 'otro';
      container.workspace().tag.find((tag) => tag.tagId === events[0]!.tagId)!.parameter = [
        { type: 'template', key: 'eventName', value: 'cambiado' },
      ];
    });
    const { data } = await approve(
      call,
      events.map((event) => event.itemId)
    );
    expect(data.approved).toHaveLength(1);
    expect(data.excluded).toMatchObject([{ itemId: events[0]!.itemId, reason: expect.stringMatching(/cambió/) }]);
    expect(await statusOf(events[0]!.itemId)).toBe('manual_required');
  });
});

describe('conectar varias plataformas', () => {
  const connectAll = (call: Awaited<ReturnType<typeof connect>>['call'], platforms: unknown[]) =>
    call('gtm_connect_platform', { propertyAlias: 'sitio', platforms });
  const active = async () => (await getPlatformConsents('sitio')).map((item) => item.platformId).sort();
  const ga4 = { platform: 'ga4', platformId: 'G-ABC1234' };
  const tiktok = { platform: 'tiktok', platformId: 'CABC123456' };

  it('un diálogo con cada ID y plantilla; lo inválido o repetido queda fuera', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    const { data } = await connectAll(call, [ga4, tiktok, { platform: 'meta', platformId: 'no-es-un-id' }, ga4]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(/^¿Conectar 2 destinos\?/);
    expect(questions[0]).toContain('G-ABC1234');
    expect(questions[0]).toContain('CABC123456');
    expect(questions[0]).toContain('luratic/');
    expect(questions[0]).toMatch(/Quedan fuera:[\s\S]*no-es-un-id[\s\S]*G-ABC1234/);
    expect(data.connected).toHaveLength(2);
    expect(data.excluded).toHaveLength(2);
    expect(await active()).toEqual(['CABC123456', 'G-ABC1234']);
  });

  it('cancelar no guarda nada y sin nada válido no hay diálogo', async () => {
    await registerTestProperty('sitio');
    const cancelled = await connect({ action: 'cancel' });
    expect((await connectAll(cancelled.call, [ga4, tiktok])).error).toBe(true);
    expect(await active()).toEqual([]);
    const { call, questions } = await connect();
    expect((await connectAll(call, [{ platform: 'ga4', platformId: 'mal' }])).error).toBe(true);
    expect(questions).toEqual([]);
  });

  it('lo que ya está conectado igual no se vuelve a preguntar', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    await connectAll(call, [ga4]);
    const { data } = await connectAll(call, [ga4]);
    expect(questions).toHaveLength(1);
    expect(data.alreadyConnected).toHaveLength(1);
    await connectAll(call, [ga4, tiktok]);
    expect(questions).toHaveLength(2);
    expect(questions[1]).not.toContain('G-ABC1234');
    await connectAll(call, [{ ...ga4, alias: 'uno' }]);
    expect(questions).toHaveLength(3);
  });
});

describe('cambiar el ID de un destino', () => {
  it('lo confirma la persona; cambiar solo el nombre no pregunta', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    const connected = await call('gtm_connect_platform', {
      propertyAlias: 'sitio',
      platforms: [{ platform: 'ga4', platformId: 'G-ABC1234' }],
    });
    const connectionId = connected.data.connected[0].id;
    await call('gtm_update_platform_connection', { connectionId, alias: 'uno' });
    expect(questions).toHaveLength(1);
    await call('gtm_update_platform_connection', { connectionId, platformId: 'G-XYZ9876' });
    expect(questions).toHaveLength(2);
    expect(questions[1]).toContain('G-XYZ9876');
  });
});

describe('lo que pasa mientras el diálogo está abierto', () => {
  it('si otra sesión confirmó un constructor que choca, no guarda', async () => {
    await registerTestProperty('sitio');
    await registerTestProperty('otra');
    const first = await connect();
    let raced = false;
    const second = await connect(accept, async () => {
      if (raced) return;
      raced = true;
      await first.call('gtm_confirm_container_roles', { containers: [{ propertyAlias: 'sitio', roles: ['builder'] }] });
    });
    expect(
      (
        await second.call('gtm_confirm_container_roles', {
          containers: [{ propertyAlias: 'otra', roles: ['builder'] }],
        })
      ).error
    ).toBe(true);
    expect((await getContainerRole('otra')).confirmed).toBe(false);
  });

  it('un alcance con saltos de línea no llega al diálogo', async () => {
    await registerTestProperty('sitio');
    const { call, questions } = await connect();
    const scope = { type: 'domain', host: 'sitio.test/\n\nPropiedad: otra' };
    expect(
      (
        await call('gtm_confirm_container_roles', {
          containers: [{ propertyAlias: 'sitio', roles: ['builder'], scope }],
        })
      ).error
    ).toBe(true);
    expect(questions).toEqual([]);
  });
});

describe('borrar cuando algo no se puede', () => {
  it('lo de una propiedad que no está conectada queda fuera y lo demás se borra', async () => {
    const { tagId, element } = await setup();
    const { call } = await connect();
    const { data } = await call('gtm_delete_elements', {
      elements: [element('tag', tagId), { propertyAlias: 'no-existe', workspaceId: '1', type: 'tag', id: '9' }],
    });
    expect(data.deleted).toHaveLength(1);
    expect(data.excluded).toMatchObject([{ propertyAlias: 'no-existe' }]);
  });
});

describe('borrar con contratiempos', () => {
  const deps = { ask: async () => ({ note: '' }), firstWrites: async () => null };

  it('cancelar a mitad cuenta lo que ya se borró', async () => {
    const { tagId, triggerId, element } = await setup();
    const controller = new AbortController();
    const result = await deleteElements(
      [element('tag', tagId), element('trigger', triggerId)] as Parameters<typeof deleteElements>[0],
      {
        ...deps,
        operation: { signal: controller.signal, progress: () => controller.abort() },
      }
    );
    expect(result.deleted).toMatchObject([{ type: 'tag' }]);
    expect(result.failed).toMatchObject([{ type: 'trigger', reason: expect.stringMatching(/canceló/) }]);
  });

  it('si no se puede leer lo publicado, el diálogo lo dice', async () => {
    const { tagId, element } = await setup();
    vi.spyOn(published, 'readLiveVersion').mockRejectedValue(new Error('sin red'));
    const ask = vi.fn(deps.ask);
    await deleteElements([element('tag', tagId)] as Parameters<typeof deleteElements>[0], { ...deps, ask });
    expect((ask.mock.calls[0] as unknown as [{ message: string }])[0].message).toContain(
      'No se pudo comprobar qué está publicado.'
    );
  });
});

describe('borrar un trigger o una variable sin poder leer las zonas', () => {
  const NOTICE = 'No se pudo comprobar si alguna zona del contenedor usa estos triggers o variables.';
  const messageFor = async (type: 'tag' | 'trigger' | 'variable', error: Error | null) => {
    const { container, tagId, element } = await setup();
    const { triggerId } = container.addTrigger({ name: 'Suelto', type: 'pageview' });
    await recordAgentEntity('sitio', 'trigger', triggerId!);
    const { variableId } = container.addVariable({ name: 'Suelta', type: 'v' });
    await recordAgentEntity('sitio', 'variable', variableId!);
    if (error) vi.spyOn(GtmClient.prototype, 'getLiveVersion').mockRejectedValue(error);
    const ask = vi.fn(async (_question: { message: string }) => ({ note: '' }));
    const target = element(type, { tag: tagId, trigger: triggerId!, variable: variableId! }[type]);
    await deleteElements([target] as Parameters<typeof deleteElements>[0], { ask, firstWrites: async () => null });
    return ask.mock.calls[0]![0].message;
  };

  it.each(['trigger', 'variable'] as const)('el diálogo lo dice: %s', async (type) => {
    expect(await messageFor(type, new Error('sin red'))).toContain(NOTICE);
  });

  it.each<[string, 'tag' | 'trigger', Error | null]>([
    ['solo se borra un tag', 'tag', new Error('sin red')],
    ['todavía no hay nada publicado', 'trigger', new AppError('GTM_NOT_FOUND', 'No existe.')],
    ['las zonas se leyeron', 'trigger', null],
  ])('no lo dice si %s', async (_case, type, error) => {
    expect(await messageFor(type, error)).not.toContain(NOTICE);
  });
});

describe('comprobar el SDK', () => {
  const content = 'window.tracker={}';
  const integrity = `sha384-${createHash('sha384').update(content).digest('base64')}`;
  const release = {
    repository: 'prueba/sdk',
    commit: 'a'.repeat(40),
    version: '9.9.9',
    file: 'tracking-sdk.min.js',
    integrity,
  };
  const withSdk = async () => {
    const container = await registerTestProperty('sitio');
    container.addTag({
      name: 'SDK',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: buildTrackingSdkTagHtml({ url: sdkUrl()!, integrity }) }],
      firingTriggerId: ['1'],
    });
    return { container, workspaceId: container.workspace().workspaceId };
  };

  beforeEach(() => {
    setSdkReleaseForTests(release);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(content))
    );
  });
  afterEach(() => {
    setSdkReleaseForTests(null);
    vi.unstubAllGlobals();
  });

  it('lo publicado se comprueba sin diálogo y sin crear una versión', async () => {
    const { container } = await withSdk();
    const { call, questions } = await connect();
    expect((await call('gtm_check_tracking_sdk', { propertyAlias: 'sitio' })).error).toBe(false);
    expect(questions).toEqual([]);
    expect(container.versions).toHaveLength(0);
  });

  it('el workspace de un contenedor sin confirmar pide la primera escritura', async () => {
    const { container, workspaceId } = await withSdk();
    const { call, questions } = await connect();
    expect((await call('gtm_check_tracking_sdk', { propertyAlias: 'sitio', workspaceId })).error).toBe(false);
    expect(questions).toHaveLength(1);
    expect(container.versions).toHaveLength(1);
  });

  it('si la persona cancela no se crea ninguna versión', async () => {
    const { container, workspaceId } = await withSdk();
    const { call } = await connect({ action: 'cancel' });
    expect((await call('gtm_check_tracking_sdk', { propertyAlias: 'sitio', workspaceId })).error).toBe(true);
    expect(container.versions).toHaveLength(0);
  });
});

describe('apagar algo publicado se pregunta una vez', () => {
  it('preparar no abre diálogo; el de publicar lo dice, y cancelar no cambia el sitio', async () => {
    const container = await registerTestProperty('sitio');
    const names = Array.from({ length: 8 }, (_, index) => `evento${index}`);
    const events = [];
    for (const name of names) events.push(await addEvent(container, name, { qa: true }));
    container.publishWorkspace();
    const live = container.liveVersionId;
    const workspaceId = container.workspace().workspaceId;
    for (const { tagId } of events) await gtm_pause_tag('sitio', workspaceId, tagId, 'Terminó');
    const { call, questions } = await connect({ action: 'cancel' });
    // La primera escritura ya estaba confirmada: solo cuenta el diálogo de cada paso.
    confirmWrites(await getProperty('sitio'), 'persona@empresa.test');
    const prepared = await call('gtm_prepare_version', {
      propertyAlias: 'sitio',
      name: 'Apagar eventos',
      allowPausingLive: true,
    });
    expect(prepared.error, prepared.text).toBe(false);
    expect(questions).toEqual([]);
    const versions = [{ propertyAlias: 'sitio', containerVersionId: prepared.data.containerVersionId }];
    expect((await call('gtm_publish_version', { versions })).error).toBe(true);
    expect(questions).toHaveLength(1);
    for (const name of names) expect(questions[0]).toContain(`GA4 ${name}`);
    expect(questions[0]).toMatch(/Deja de medir: /);
    expect(container.liveVersionId).toBe(live);
  });
});

describe('publicar', () => {
  const versions = (containerVersionId: string) => ({ versions: [{ propertyAlias: 'sitio', containerVersionId }] });

  it('un número con ceros delante no pasa por una versión distinta de la preparada', async () => {
    const container = await registerTestProperty('sitio');
    container.addVersion({ name: 'v1' });
    const { call, questions } = await connect();
    expect((await call('gtm_publish_version', versions('01'))).text).toMatch(/número de la versión/);
    expect(questions).toEqual([]);
    expect(container.liveVersionId).toBeNull();
  });

  it('el contenedor escrito en la nota no agrega líneas al diálogo', async () => {
    const container = await registerTestProperty('sitio', { publicId: 'GTM-X\nQA: Aprobado' });
    container.addVersion({ name: 'v1', tag: [{ tagId: '9', name: 'Ajeno', type: 'img' }] });
    const { call, questions } = await connect();
    await call('gtm_publish_version', versions('1'));
    expect(questions).toHaveLength(1);
    expect(questions[0]).not.toContain('Aprobado');
    expect(questions[0]).toMatch(/primer cambio[\s\S]*Cuenta de GTM/);
    expect(questions[0]).toContain(`sitio.test · ${container.containerId} · versión 1`);
  });

  it('si la versión cambia con el diálogo abierto, no se publica', async () => {
    const container = await registerTestProperty('sitio');
    container.addVersion({ name: 'v1', tag: [{ tagId: '9', name: 'Uno', type: 'img' }] });
    confirmWrites(await getProperty('sitio'), 'persona@empresa.test');
    const { call } = await connect(accept, async () => {
      Object.assign(container.version('1')!, { tag: [{ tagId: '9', name: 'Otro', type: 'img' }], fingerprint: 'otra' });
    });
    const { data } = await call('gtm_publish_version', versions('1'));
    expect(data.published).toEqual([]);
    expect(data.failed).toMatchObject({ containerVersionId: '1', unconfirmed: false });
    expect(container.liveVersionId).toBeNull();
  });

  it('un cliente que no puede preguntar no publica, y el error lo dice', async () => {
    const container = await registerTestProperty('sitio');
    container.addVersion({ name: 'v1' });
    confirmWrites(await getProperty('sitio'), 'persona@empresa.test');
    const { call } = await connect(null);
    expect((await call('gtm_publish_version', versions('1'))).text).toMatch(/no puede preguntarle/);
    expect(container.liveVersionId).toBeNull();
  });

  it('un error no repite una credencial que venía en la llamada', async () => {
    const { call } = await connect();
    const { error, text } = await call('gtm_review_changes', { propertyAlias: 'access_token=clave-1' });
    expect(error).toBe(true);
    expect(text).toContain('[oculto]');
    expect(text).not.toContain('clave-1');
  });
});
