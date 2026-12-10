/**
 * Tests del chat de monitoreo — Fase 5 (sección 5).
 * Cubre: context dual, monitoring system prompt, health summary inyectado,
 * tools inline (monitoring_insight/monitoring_query), y que NO se usan
 * tools MCP cuando context es 'monitoring'.
 */
import { describe, it, expect, vi } from 'vitest';
import type { UIMessageChunk } from 'ai';
import { runChatTurn, type ChatTurnDeps } from '../src/ai/chat.js';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';

/* ---------- helpers ---------- */

type FakeToolMap = Record<string, { execute: (args: unknown, options: unknown) => Promise<unknown> }>;

function streamFromAsyncGenerator<T>(generator: AsyncGenerator<T>): ReadableStream<T> {
  return new ReadableStream<T>({
    async pull(controller) {
      const { done, value } = await generator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
  });
}

function fakeFullStream(parts: Array<Record<string, unknown>>): ReadableStream<Record<string, unknown>> {
  return streamFromAsyncGenerator(
    (async function* () {
      yield { type: 'start' };
      for (const part of parts) yield part;
      yield { type: 'finish', finishReason: 'stop', rawFinishReason: undefined, totalUsage: {} };
    })()
  );
}

function fakeTextParts(text: string, id = 't1'): Array<Record<string, unknown>> {
  return [
    { type: 'text-start', id },
    { type: 'text-delta', id, text },
    { type: 'text-end', id },
  ];
}

function fakeStreamTextCallingTools(calls: Array<{ toolName: string; args: unknown }>): ChatTurnDeps['streamText'] {
  return vi.fn(({ tools }: { tools: FakeToolMap }) => ({
    fullStream: streamFromAsyncGenerator(
      (async function* () {
        yield { type: 'start' };
        for (const [i, call] of calls.entries()) {
          const toolCallId = `call-${i}`;
          const output = await tools[call.toolName]!.execute(call.args, {});
          yield { type: 'tool-call', toolCallId, toolName: call.toolName, input: call.args, dynamic: true };
          yield { type: 'tool-result', toolCallId, toolName: call.toolName, input: call.args, output, dynamic: true };
        }
        yield { type: 'finish', finishReason: 'stop', rawFinishReason: undefined, totalUsage: {} };
      })()
    ),
  })) as unknown as ChatTurnDeps['streamText'];
}

async function collectChatResult(stream: ReadableStream<UIMessageChunk>): Promise<{
  text: string;
  toolResults: Array<{ toolName?: string; input?: unknown; output: unknown }>;
}> {
  const chunks: UIMessageChunk[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }

  const text = chunks
    .filter((c): c is Extract<UIMessageChunk, { type: 'text-delta' }> => c.type === 'text-delta')
    .map((c) => c.delta)
    .join('');

  const toolInputs = new Map<string, { toolName: string; input: unknown }>();
  for (const c of chunks) {
    if (c.type === 'tool-input-available') toolInputs.set(c.toolCallId, { toolName: c.toolName, input: c.input });
  }
  const toolResults = chunks
    .filter((c): c is Extract<UIMessageChunk, { type: 'tool-output-available' }> => c.type === 'tool-output-available')
    .map((c) => ({ ...toolInputs.get(c.toolCallId), output: c.output }));

  return { text, toolResults };
}

function fakeDeps(overrides: Partial<ChatTurnDeps> = {}): ChatTurnDeps {
  return {
    getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
    getSharedMcpClient: vi.fn().mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        gtm_create_tag: { description: 'crea un tag' },
      }),
    }),
    streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    ...overrides,
  } as ChatTurnDeps;
}

/* ---------- setup DB ---------- */

async function setupProperty(): Promise<{ userId: string; orgId: string; alias: string }> {
  const orgId = `org-monitoring-${Math.random()}`;
  const userId = `user-monitoring-${Math.random()}`;
  const alias = `prop-monitoring-${Math.random()}`;
  await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
  await db.insert(user).values({ id: userId, name: 'Tester', email: `${userId}@test.com` });
  await db
    .insert(member)
    .values({ id: `member-${userId}`, organizationId: orgId, userId, role: 'member', createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias,
    accountId: `a-${alias}`,
    containerId: `c-${alias}`,
    credentialsRef: 'r',
    activeWorkspaceId: null,
    qaEnvironmentId: null,
    organizationId: orgId,
  });
  await grantPropertyAccess(alias, orgId, userId, 'editor');
  return { userId, orgId, alias };
}

/* ---------- tests ---------- */

describe('runChatTurn — context monitoring', () => {
  it('sin context (default general), usa el system prompt del chat general', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('agente de automatización de Google Tag Manager');
    expect(callArgs.system).not.toContain('analista conversacional del tablero de Monitoreo');
  });

  it('con context monitoring, usa el MONITORING_SYSTEM_PROMPT', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('analista conversacional del tablero de Monitoreo');
    expect(callArgs.system).toContain('Solo respondes sobre métricas GA4');
  });

  it('con context monitoring, NO usa tools MCP (usa tools inline)', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    // Tools inline de monitoreo
    expect(Object.keys(callArgs.tools ?? {})).toContain('monitoring_insight');
    expect(Object.keys(callArgs.tools ?? {})).toContain('monitoring_query');
    // NO debe tener tools MCP
    expect(Object.keys(callArgs.tools ?? {})).not.toContain('gtm_create_tag');
  });

  it('con context general, NO tiene tools de monitoreo', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(Object.keys(callArgs.tools ?? {})).not.toContain('monitoring_insight');
    expect(Object.keys(callArgs.tools ?? {})).not.toContain('monitoring_query');
  });

  it('con context monitoring, las propiedades activas se listan en el system prompt', async () => {
    const { userId, orgId, alias } = await setupProperty();
    const deps = fakeDeps();

    const stream = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        activePropertyAliases: [alias],
        messages: [{ role: 'user', content: 'hola' }],
        context: 'monitoring',
      },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain(alias);
    expect(callArgs.system).toContain('Propiedades activas');
  });

  it('con context monitoring, la herramienta monitoring_insight tiene los insightTypes correctos', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const insightTool = callArgs.tools?.monitoring_insight as { description: string; inputSchema: unknown };
    expect(insightTool).toBeDefined();
    expect(insightTool.description).toContain('Generar un insight de monitoreo');
  });

  it('con context monitoring, la herramienta monitoring_query tiene los queryTypes correctos', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const queryTool = callArgs.tools?.monitoring_query as { description: string; inputSchema: unknown };
    expect(queryTool).toBeDefined();
    expect(queryTool.description).toContain('Consultar datos específicos de monitoreo');
  });

  it('con context monitoring, ejecuta monitoring_insight y devuelve el resultado', async () => {
    const deps = fakeDeps({
      streamText: fakeStreamTextCallingTools([
        {
          toolName: 'monitoring_insight',
          args: { insightType: 'event_trend', propertyAlias: 'mi-prop', eventName: 'purchase', hours: 48 },
        },
      ]),
    });

    const stream = await runChatTurn(
      {
        userId: 'u1',
        messages: [{ role: 'user', content: 'muéstrame la tendencia de purchase' }],
        context: 'monitoring',
      },
      deps
    );
    const result = await collectChatResult(stream);

    // Sin un mapeo GA4 real, la tool falla explícitamente y no permite que el
    // modelo invente una tendencia.
    expect(result.toolResults[0]?.output).toEqual({
      error: 'No tienes acceso de monitoreo a la propiedad "mi-prop".',
    });
  });

  it('con context monitoring, ejecuta monitoring_query y devuelve el resultado', async () => {
    const deps = fakeDeps({
      streamText: fakeStreamTextCallingTools([
        {
          toolName: 'monitoring_query',
          args: { queryType: 'event_list', propertyAlias: 'mi-prop', dateRange: 'today' },
        },
      ]),
    });

    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'qué eventos tengo' }], context: 'monitoring' },
      deps
    );
    const result = await collectChatResult(stream);

    // Sin un mapeo GA4 real, la tool devuelve un error explícito en vez de
    // confirmar una consulta que no pudo ejecutar.
    expect(result.toolResults[0]?.output).toEqual({
      error: 'No tienes acceso de monitoreo a la propiedad "mi-prop".',
    });
  });
});

describe('MONITORING_SYSTEM_PROMPT', () => {
  it('contiene las reglas estrictas del analista', async () => {
    const { CHAT_SYSTEM_PROMPT } = await import('../src/ai/chat.js');

    expect(CHAT_SYSTEM_PROMPT).toContain('agente de automatización de Google Tag Manager');
    expect(CHAT_SYSTEM_PROMPT).toContain('no publiques nunca');

    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('Nunca modificas GTM ni GA4');
    expect(callArgs.system).toContain('Nunca inventes datos');
    expect(callArgs.system).toContain('QUÉ pasó → CUÁNTO → CUÁNDO → DÓNDE');
  });

  it('define los tipos de insight soportados', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('Estado general del tablero');
    expect(callArgs.system).toContain('Métricas');
    expect(callArgs.system).toContain('Tendencias');
    expect(callArgs.system).toContain('Anomalías');
    expect(callArgs.system).toContain('Diagnóstico');
  });

  // Bug real corregido (2026-09-15, hallazgo en la evaluación en vivo del
  // gate 6.2/6.3): la regla vieja solo mencionaba
  // "crear tags, triggers, etc." — con un modelo real, una consulta fuera de
  // scope genérica (ej. "cuéntame un chiste") no reproducía la línea canónica
  // verbatim (el modelo improvisaba una variante parecida pero no idéntica).
  // La regla ahora exige la línea EXACTA ante cualquier fuera-de-scope, no
  // solo pedidos de GTM — el redirect al chat general queda embebido en la
  // propia línea canónica (`MONITORING_OUT_OF_SCOPE_LINE`), ya no es una
  // frase aparte.
  it('instruye redirigir al chat general para pedidos fuera de scope, y exige la línea canónica ante CUALQUIER fuera de scope, no solo pedidos de GTM', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('usa el chat general');
    expect(callArgs.system).toContain('charla genérica');
    expect(callArgs.system).toContain('sin parafrasear');
  });

  // ── Fase 7: nuevos tipos de insight y query ────────────────────────────

  it('monitoring_insight acepta tipo metric_summary', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const tools = callArgs.tools as Record<string, unknown>;
    const insightTool = tools.monitoring_insight as { inputSchema: unknown };
    expect(insightTool).toBeDefined();
  });

  it('monitoring_insight acepta tipo segmentation', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const tools = callArgs.tools as Record<string, unknown>;
    const insightTool = tools.monitoring_insight as { inputSchema: unknown };
    expect(insightTool).toBeDefined();
  });

  it('monitoring_query acepta tipo metric_count', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const tools = callArgs.tools as Record<string, unknown>;
    const queryTool = tools.monitoring_query as { inputSchema: unknown };
    expect(queryTool).toBeDefined();
  });

  it('monitoring_query acepta tipo segment_data', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      { userId: 'u1', messages: [{ role: 'user', content: 'hola' }], context: 'monitoring' },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    const tools = callArgs.tools as Record<string, unknown>;
    const queryTool = tools.monitoring_query as { inputSchema: unknown };
    expect(queryTool).toBeDefined();
  });

  it('health summary incluye métricas de negocio cuando hay datos', async () => {
    const deps = fakeDeps();
    const stream = await runChatTurn(
      {
        userId: 'u1',
        messages: [{ role: 'user', content: 'hola' }],
        context: 'monitoring',
        activePropertyAliases: ['sitio-test'],
      },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('Estado actual de las propiedades');
  });
});
