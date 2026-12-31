/**
 * Gateway de Stape: concurrencia acotada y adaptativa, espera y reintento ante
 * cuota, y lecturas simultáneas compartidas (ver stape/gateway.ts, scheduler.ts, retry.ts).
 * La lista permitida (policy.ts) no cambia: se comprueba que sigue mandando.
 */
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GtmClient, type GtmPropertyRecord } from '../src/gtm/client.js';
import { createGateway, type ToolResult, type Transport } from '../src/stape/gateway.js';
import { backoffDelay, DEFAULT_RETRY_POLICY, isRetrySafe, parseRetryAfter } from '../src/stape/retry.js';
import { concurrencyFromEnv, createScheduler } from '../src/stape/scheduler.js';
import { createStapeTagmanager } from '../src/stape/tagmanager-facade.js';

const property = { accountId: '10', containerId: '20' } as unknown as GtmPropertyRecord;
const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const fail = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => vi.useRealTimers());

describe('parseRetryAfter y backoffDelay', () => {
  it('lee segundos, milisegundos y fechas; ignora lo demás', () => {
    expect(parseRetryAfter('429 Too Many Requests. Retry-After: 12')).toBe(12_000);
    expect(parseRetryAfter('quota exceeded, retry after 1500 ms')).toBe(1500);
    expect(
      parseRetryAfter('Retry-After: Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))
    ).toBe(30_000);
    expect(parseRetryAfter('Retry-After: 99999')).toBe(300_000);
    expect(parseRetryAfter('429 quota exceeded')).toBeNull();
  });

  it('crece de forma exponencial con jitter acotado y respeta Retry-After', () => {
    const policy = { ...DEFAULT_RETRY_POLICY, baseDelayMs: 1000, maxDelayMs: 8000 };
    expect(backoffDelay(1, null, policy, () => 0)).toBe(500);
    expect(backoffDelay(1, null, policy, () => 1)).toBe(1000);
    expect(backoffDelay(3, null, policy, () => 1)).toBe(4000);
    expect(backoffDelay(10, null, policy, () => 1)).toBe(8000);
    // Con Retry-After nunca se espera menos de lo pedido.
    expect(backoffDelay(1, 5000, policy, () => 0)).toBe(5000);
    expect(backoffDelay(1, 5000, policy, () => 1)).toBe(5500);
  });

  it('solo se repite lo que es seguro repetir', () => {
    const safe = (args: Record<string, unknown>) => isRetrySafe('gtm', args);
    for (const action of [
      'get',
      'list',
      'live',
      'latest',
      'getStatus',
      'update',
      'moveEntitiesToFolder',
      'sync',
      'quickPreview',
    ]) {
      expect(safe({ action })).toBe(true);
    }
    expect(safe({})).toBe(true); // herramientas de solo lectura sin `action`
    for (const action of [
      'create',
      'remove',
      'createVersion',
      'publish',
      'importFromGallery',
      'resolveConflict',
      'desconocida',
    ]) {
      expect(safe({ action })).toBe(false);
    }
  });
});

describe('cuota: espera y reintento', () => {
  it('reintenta una lectura con espera exponencial y devuelve el resultado', async () => {
    const sleeps: number[] = [];
    const transport = vi.fn<Transport>();
    transport
      .mockResolvedValueOnce(fail('Error 429: quota exceeded'))
      .mockResolvedValueOnce(fail('429'))
      .mockResolvedValueOnce(ok({ data: 1 }));
    const call = createGateway(transport, { sleep: async (ms) => void sleeps.push(ms), random: () => 1 });

    await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).resolves.toEqual({ data: 1 });

    expect(transport).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([2000, 4000]);
  });

  it('respeta Retry-After y usa temporizadores falsos sin esperar de verdad', async () => {
    vi.useFakeTimers();
    const transport = vi.fn<Transport>();
    transport.mockResolvedValueOnce(fail('429 rate limit. Retry-After: 7')).mockResolvedValueOnce(ok({ ok: true }));
    const call = createGateway(transport, { random: () => 0 });

    const pending = call('agent', 'gtm', 'gtm_tag_read', { action: 'get' });
    await vi.advanceTimersByTimeAsync(6900);
    expect(transport).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toEqual({ ok: true });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('se rinde tras los intentos máximos con un mensaje en español', async () => {
    const transport = vi.fn<Transport>(async () => fail('429 quota'));
    const sleep = vi.fn(async () => undefined);
    const call = createGateway(transport, { sleep, random: () => 0 });

    const error = await call('agent', 'gtm', 'gtm_tag_read', { action: 'list' }).catch((e: unknown) => e);

    expect(transport).toHaveBeenCalledTimes(DEFAULT_RETRY_POLICY.maxAttempts);
    expect(error).toMatchObject({ code: 'GTM_QUOTA_EXCEEDED', retryable: true });
    expect((error as Error).message).toMatch(/Google limitó las consultas a Tag Manager/);
    expect((error as Error).message).toMatch(/reintentando/);
  });

  it('se rinde cuando la espera acumulada superaría el tiempo máximo', async () => {
    const transport = vi.fn<Transport>(async () => fail('429 quota. Retry-After: 40'));
    const sleep = vi.fn(async () => undefined);
    const call = createGateway(transport, { sleep, random: () => 0 });

    await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).rejects.toMatchObject({
      code: 'GTM_QUOTA_EXCEEDED',
    });

    // 40 s caben una vez (tope de 60 s); la segunda espera lo superaría.
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('no reintenta una escritura que no es idempotente y avisa por qué', async () => {
    const transport = vi.fn<Transport>(async () => fail('429 quota'));
    const sleep = vi.fn(async () => undefined);
    const call = createGateway(transport, { sleep });

    for (const [tool, action] of [
      ['gtm_tag_write', 'create'],
      ['gtm_workspace_write', 'createVersion'],
      ['gtm_version_write', 'remove'],
    ] as const) {
      transport.mockClear();
      const error = await call('agent', 'gtm', tool, { action }).catch((e: unknown) => e);
      expect(transport).toHaveBeenCalledTimes(1);
      expect((error as Error).message).toMatch(/no se repite solo para no duplicarlo/);
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  it('una actualización con huella sí se reintenta', async () => {
    const transport = vi.fn<Transport>();
    transport.mockResolvedValueOnce(fail('429')).mockResolvedValueOnce(ok({ updated: true }));
    const call = createGateway(transport, { sleep: async () => undefined });

    await expect(call('agent', 'gtm', 'gtm_tag_write', { action: 'update', fingerprint: 'f' })).resolves.toEqual({
      updated: true,
    });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('un error que no es de cuota no se reintenta y la lista permitida sigue mandando', async () => {
    const transport = vi.fn<Transport>(async () => fail('404 not found'));
    const call = createGateway(transport, { sleep: async () => undefined });

    await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'get' })).rejects.toMatchObject({
      code: 'GTM_NOT_FOUND',
    });
    expect(transport).toHaveBeenCalledTimes(1);
    await expect(call('agent', 'gtm', 'gtm_version_write', { action: 'publish' })).rejects.toMatchObject({
      code: 'GTM_PERMISSION_DENIED',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('respuestas de Stape', () => {
  const only = (transport: Transport) => createGateway(transport, { sleep: async () => undefined });
  const lost = () => new McpError(ErrorCode.RequestTimeout, 'Request timed out');

  it('si se pierde la respuesta de una creación, no invita a repetirla a ciegas', async () => {
    for (const error of [lost(), new TypeError('fetch failed')]) {
      const transport = vi.fn<Transport>(async () => Promise.reject(error));
      await expect(only(transport)('agent', 'gtm', 'gtm_tag_write', { action: 'create' })).rejects.toMatchObject({
        code: 'GTM_API_ERROR',
        retryable: false,
        message: expect.stringMatching(/no se sabe si el cambio quedó hecho\. Revisa .* antes de repetirlo/),
      });
      expect(transport).toHaveBeenCalledTimes(1);
    }
  });

  it('si se pierde la de una lectura, se puede repetir', async () => {
    const call = only(async () => Promise.reject(lost()));
    await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).rejects.toMatchObject({ retryable: true });
    await expect(call('agent', 'ga4', 'run_report')).rejects.toMatchObject({ code: 'GA4_API_ERROR', retryable: true });
  });

  it('un límite que llega solo en el estado HTTP espera y se reintenta, salvo en una escritura', async () => {
    const limit = () => Promise.reject(new StreamableHTTPError(429, 'Error POSTing to endpoint: '));
    const read = vi
      .fn<Transport>(limit)
      .mockImplementationOnce(limit)
      .mockResolvedValueOnce(ok({ data: [] }));
    await expect(only(read)('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).resolves.toEqual({ data: [] });
    expect(read).toHaveBeenCalledTimes(2);

    const write = vi.fn<Transport>(limit);
    await expect(only(write)('agent', 'gtm', 'gtm_tag_write', { action: 'create' })).rejects.toMatchObject({
      code: 'GTM_QUOTA_EXCEEDED',
      message: expect.stringMatching(/Google limitó las consultas/),
    });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('si Google falla a mitad de un cambio, no dice que no se hizo', async () => {
    for (const text of ['Error 503: The service is currently unavailable.', 'Backend Error', '504 Deadline exceeded']) {
      const call = only(async () => fail(text));
      await expect(call('agent', 'gtm', 'gtm_tag_write', { action: 'create' })).rejects.toMatchObject({
        retryable: false,
        message: expect.stringMatching(/no se sabe si el cambio quedó hecho/),
      });
      // Una lectura no cambia nada: se muestra lo que respondió.
      await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'list' })).rejects.toMatchObject({ cause: text });
    }
  });

  it('un rechazo de Stape no deja la duda', async () => {
    const call = only(async () => Promise.reject(new McpError(ErrorCode.InvalidParams, 'name is required')));
    await expect(call('agent', 'gtm', 'gtm_tag_write', { action: 'create' })).rejects.toMatchObject({
      message: expect.not.stringMatching(/no se sabe/),
      cause: expect.stringContaining('name is required'),
    });
  });

  it.each([
    ["Tag 'quota' not found", 'GTM_NOT_FOUND'],
    ['Trigger 429 not found', 'GTM_NOT_FOUND'],
    ['Container 403 is invalid', 'GTM_API_ERROR'],
    ['{"error":{"code":429}}', 'GTM_QUOTA_EXCEEDED'],
    ['Request failed with status code 429', 'GTM_QUOTA_EXCEEDED'],
    ["Quota exceeded for quota metric 'Queries'", 'GTM_QUOTA_EXCEEDED'],
    ['Error 409: conflict', 'GTM_CONFLICT'],
    ['HTTP 403 Forbidden', 'GTM_PERMISSION_DENIED'],
  ])('clasifica «%s» como %s', async (text, code) => {
    const call = createGateway(async () => fail(text), {
      sleep: async () => undefined,
      retry: { ...DEFAULT_RETRY_POLICY, maxAttempts: 1 },
    });
    await expect(call('agent', 'gtm', 'gtm_tag_read', { action: 'get' })).rejects.toMatchObject({ code });
  });
});

describe('concurrencia acotada', () => {
  function slowTransport(delayMs = 5) {
    const state = { active: 0, peak: 0, calls: 0 };
    const transport: Transport = async () => {
      state.calls += 1;
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      state.active -= 1;
      return ok({ ok: true });
    };
    return { transport, state };
  }

  it('nunca pasan más llamadas a la vez que el límite (4 por defecto)', async () => {
    const { transport, state } = slowTransport();
    const call = createGateway(transport, { scheduler: createScheduler({ max: 4 }) });

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        call('agent', 'gtm', 'gtm_tag_read', { action: 'get', tagId: String(index) })
      )
    );

    expect(state.calls).toBe(20);
    expect(state.peak).toBe(4);
  });

  it('un error de cuota baja la concurrencia a 1 y sube de nuevo con el tiempo', async () => {
    let now = 0;
    const scheduler = createScheduler({ max: 4, recoverAfterMs: 1000, now: () => now });
    scheduler.reportQuota();
    expect(scheduler.limit).toBe(1);

    const state = { active: 0, peak: 0 };
    const work = async () => {
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      await tick();
      state.active -= 1;
    };
    await Promise.all(Array.from({ length: 6 }, () => scheduler.run(work)));
    expect(state.peak).toBe(1);

    now += 1000;
    await scheduler.run(work);
    expect(scheduler.limit).toBe(2);
    now += 1000;
    await scheduler.run(work);
    expect(scheduler.limit).toBe(3);
    now += 1000;
    await scheduler.run(work);
    expect(scheduler.limit).toBe(4);
  });

  it('un 429 en una llamada frena a las demás: no hay dos a la vez mientras dure', async () => {
    const state = { active: 0, peakAfterQuota: 0, quotaSeen: false };
    let first = true;
    const transport: Transport = async () => {
      state.active += 1;
      if (state.quotaSeen) state.peakAfterQuota = Math.max(state.peakAfterQuota, state.active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      state.active -= 1;
      if (first) {
        first = false;
        state.quotaSeen = true;
        return fail('429 quota');
      }
      return ok({ ok: true });
    };
    const call = createGateway(transport, {
      scheduler: createScheduler({ max: 4, recoverAfterMs: 60_000 }),
      sleep: async () => undefined,
    });

    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        call('agent', 'gtm', 'gtm_tag_read', { action: 'get', tagId: String(index) })
      )
    );

    expect(state.peakAfterQuota).toBe(1);
  });

  it('GTM_AGENT_STAPE_CONCURRENCY solo acepta enteros de 1 a 8', () => {
    expect(concurrencyFromEnv(undefined)).toBe(4);
    expect(concurrencyFromEnv('2')).toBe(2);
    expect(concurrencyFromEnv('0')).toBe(4);
    expect(concurrencyFromEnv('99')).toBe(4);
    expect(concurrencyFromEnv('abc')).toBe(4);
  });
});

describe('lecturas simultáneas compartidas', () => {
  it('dos lecturas idénticas a la vez hacen una sola llamada; al terminar, la siguiente vuelve a leer', async () => {
    const transport = vi.fn<Transport>(async () => {
      await tick();
      return ok({ data: [1] });
    });
    const call = createGateway(transport);

    const [a, b] = await Promise.all([
      call('agent', 'gtm', 'gtm_tag_read', { action: 'list', page: 1 }),
      call('agent', 'gtm', 'gtm_tag_read', { action: 'list', page: 1 }),
    ]);
    expect(transport).toHaveBeenCalledTimes(1);
    // Cada quien recibe su copia.
    (a as { data: number[] }).data.push(2);
    expect((b as { data: number[] }).data).toEqual([1]);

    await call('agent', 'gtm', 'gtm_tag_read', { action: 'list', page: 1 });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('lo que se lee durante un cambio o después nunca es lo de antes', async () => {
    let value = 'viejo';
    const release: Array<() => void> = [];
    const call = createGateway(async (_server, _tool, args) => {
      if (args.action === 'update') {
        await tick();
        value = 'nuevo';
        return ok({});
      }
      const seen = value;
      await new Promise<void>((resolve) => release.push(resolve));
      return ok(seen);
    });
    const read = () => call('agent', 'gtm', 'gtm_tag_read', { action: 'list' });

    const before = read();
    await tick();
    const write = call('agent', 'gtm', 'gtm_tag_write', { action: 'update', tagId: '1' });
    const during = read();
    await write;
    const after = read();
    const same = read();
    await tick();
    expect(release).toHaveLength(3);
    release.forEach((resolve) => resolve());
    await Promise.all([before, during]);
    expect(await after).toBe('nuevo');
    expect(await same).toBe('nuevo');
  });

  it('lecturas con parámetros distintos y escrituras nunca se comparten', async () => {
    const transport = vi.fn<Transport>(async () => {
      await tick();
      return ok({});
    });
    const call = createGateway(transport);

    await Promise.all([
      call('agent', 'gtm', 'gtm_tag_read', { action: 'list', page: 1 }),
      call('agent', 'gtm', 'gtm_tag_read', { action: 'list', page: 2 }),
      call('agent', 'gtm', 'gtm_tag_write', { action: 'update', tagId: '1' }),
      call('agent', 'gtm', 'gtm_tag_write', { action: 'update', tagId: '1' }),
    ]);
    expect(transport).toHaveBeenCalledTimes(4);
  });
});

describe('lectura de una versión completa', () => {
  /** Versión con 65 tags, 41 triggers y 3 variables, repartida en páginas de 20 como la entrega Stape. */
  const counts = { tag: 65, trigger: 41, variable: 3 };
  function versionTransport(delayMs = 2) {
    const state = { active: 0, peak: 0, calls: 0 };
    const transport: Transport = async (_server, _tool, args) => {
      state.calls += 1;
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      state.active -= 1;
      const part = String(args.resourceType);
      const total = counts[part as keyof typeof counts] ?? 0;
      const page = Number(args.page ?? 1);
      const all = Array.from({ length: total }, (_, index) => ({ [`${part}Id`]: String(index + 1) }));
      return ok({
        version: { containerVersionId: '7', name: 'v7', fingerprint: `huella-${Math.random()}` },
        summary: { tagCount: counts.tag, triggerCount: counts.trigger, variableCount: counts.variable },
        [part]: all.slice((page - 1) * 20, page * 20),
        [`${part}Pagination`]: { hasNextPage: page * 20 < total },
      });
    };
    return { transport, state };
  }

  it('trae lo mismo que en serie, con menos tiempo y sin pasar de 4 llamadas a la vez', async () => {
    const { transport, state } = versionTransport();
    const call = createGateway(transport, { scheduler: createScheduler({ max: 4 }) });
    const api = createStapeTagmanager('agent', call);

    const { data } = await api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' });

    expect(data.tag).toHaveLength(65);
    expect(data.trigger).toHaveLength(41);
    expect(data.variable).toHaveLength(3);
    expect((data.tag ?? []).map((tag) => tag.tagId)).toEqual(
      Array.from({ length: 65 }, (_, index) => String(index + 1))
    );
    // 4 páginas de tags + 3 de triggers + 1 de variables; no se repite ninguna.
    expect(state.calls).toBe(8);
    expect(state.peak).toBeGreaterThan(1);
    expect(state.peak).toBeLessThanOrEqual(4);
  });

  it('falla en vez de devolver una parte si el resumen no cuadra con lo recibido', async () => {
    const { transport } = versionTransport();
    const call = createGateway(transport);
    const api = createStapeTagmanager('agent', call);
    const original = transport;
    const lying: Transport = async (server, tool, args) => {
      const result = await original(server, tool, args);
      const body = JSON.parse(result.content![0].text!) as { summary: Record<string, number> };
      body.summary.tagCount = 100;
      return ok(body);
    };
    const bad = createStapeTagmanager('agent', createGateway(lying));

    await expect(
      bad.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' })
    ).rejects.toThrow();
    await expect(
      api.accounts.containers.versions.get({ path: 'accounts/10/containers/20/versions/7' })
    ).resolves.toBeDefined();
  });

  it('GtmClient.getLiveVersion sigue entregando la versión completa', async () => {
    const { transport } = versionTransport();
    const client = new GtmClient(createStapeTagmanager('agent', createGateway(transport)));
    const live = await client.getLiveVersion(property);
    expect(live.tag).toHaveLength(65);
  });
});
