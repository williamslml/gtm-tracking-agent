/**
 * runChatTurn es la pieza que conecta getModelForUser() (adapter.ts) con
 * las tools del servidor MCP (mcp-client.ts) — hasta esta fase existían
 * por separado sin nada que las uniera. Se inyectan las 3 dependencias
 * (mismo patrón que GtmClient/EmailGateway) para no tocar el SDK de IA
 * real ni spawnear el servidor MCP en los tests.
 *
 * `runChatTurn` devuelve un `ReadableStream<UIMessageChunk>` (streaming
 * real, ver ai/chat.ts) en vez del objeto `{text, toolCalls, toolResults}`
 * que devolvía con `generateText`. Los 2 helpers de más abajo
 * (`fakeStreamTextCallingTools`/`collectChatResult`) hacen de puente: arman
 * un `fullStream` mínimo para el mock de `streamText`, y reconstruyen
 * `{text, toolResults}` leyendo lo que devuelve `runChatTurn` — mismo shape
 * que antes, para no reescribir cada assert de este archivo.
 */
import { describe, it, expect, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { UIMessageChunk } from 'ai';
import {
  buildMonitoringTools,
  buildSystemPrompt,
  CHAT_MAX_STEPS,
  CHAT_SYSTEM_PROMPT,
  evaluateChatTurn,
  runChatTurn,
  stripExampleSentence,
  type ChatTurnDeps,
  type MonitoringToolDeps,
} from '../src/ai/chat.js';
import { db } from '../src/db/client.js';
import { gtmProperties, member, organization, user } from '../src/db/schema.js';
import { grantPropertyAccess } from '../src/access/property-access.js';
import { createKnowledgeEvent } from '../src/gtm/knowledge.js';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

type FakeToolMap = Record<string, { execute: (args: unknown, options: unknown) => Promise<unknown> }>;

/** Envuelve un generador async en un ReadableStream real — `toUIMessageStream` llama `.getReader()` sobre `fullStream`, que un generador async plano no tiene. */
function streamFromAsyncGenerator<T>(generator: AsyncGenerator<T>): ReadableStream<T> {
  return new ReadableStream<T>({
    async pull(controller) {
      const { done, value } = await generator.next();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
  });
}

/** `fullStream` mínimo — alcanza para que `toUIMessageStream` produzca algo consumible, sin intentar ser fiel al protocolo completo del AI SDK. */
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

/**
 * streamText mock que ejecuta una lista de tool calls EN ORDEN (como haría
 * el modelo real) y arma el stream con sus resultados — reemplaza el patrón
 * `generateText: vi.fn(async ({tools}) => { const r = await tools.X.execute(...); return {toolResults:[r]}; })`
 * que usaba cada test de este archivo antes de streaming.
 */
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

/** Consume el stream que devuelve runChatTurn y reconstruye {text, toolResults} — mismo shape que devolvía generateText. */
async function collectChatResult(stream: ReadableStream<UIMessageChunk>): Promise<{
  text: string;
  toolResults: Array<{ toolName?: string; input?: unknown; output: unknown }>;
  errorText?: string;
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

  const errorChunk = chunks.find((c): c is Extract<UIMessageChunk, { type: 'error' }> => c.type === 'error');

  return { text, toolResults, errorText: errorChunk?.errorText };
}

function fakeDeps(overrides: Partial<ChatTurnDeps> = {}): ChatTurnDeps {
  return {
    getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
    getSharedMcpClient: vi.fn().mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        gtm_create_tag: { description: 'crea un tag' },
        gtm_publish_version: { description: 'publica' },
        gtm_rollback_to_version: { description: 'revierte' },
      }),
    }),
    streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    ...overrides,
  } as ChatTurnDeps;
}

describe('CHAT_SYSTEM_PROMPT', () => {
  // Pedido explícito del usuario, 2026-09-14: "no aceptan consultas... de un
  // payaso que esté jugando con el chat, que hace preguntas nada que ver" —
  // el chat único (GTM + Monitoreo GA4, mismo CHAT_SYSTEM_PROMPT para los
  // dos) tiene que declinar consultas fuera de su alcance en vez de
  // engancharse.
  it('instruye declinar consultas fuera de alcance (charla genérica, troleo) en vez de responderlas', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Alcance del chat');
    expect(CHAT_SYSTEM_PROMPT).toContain('nunca inventes una respuesta fuera de tu propósito');
  });

  it('instruye no reintentar browser_find_element/Preview 1 tras un bloqueo, y usar browser_request_manual_pick en su lugar', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('NUNCA reintentes esa misma tool contra ese baseUrl');
    expect(CHAT_SYSTEM_PROMPT).toContain('browser_request_manual_pick');
    expect(CHAT_SYSTEM_PROMPT).toContain('Nunca lo ofrezcas si browser_find_element/Preview 1 funcionan bien');
  });

  it('distingue las fases por vocabulario: el trabajo en curso es Builder, nunca "QA" — QA es la validación posterior del panel Pendientes', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('nunca uses "QA" para describir tu trabajo en curso');
    expect(CHAT_SYSTEM_PROMPT).toContain('Lo que haces mientras construyes configuraciones es el Builder');
    expect(CHAT_SYSTEM_PROMPT).toContain('Internamente distingues Builder de QA para saber qué tool llamar en cada momento');
  });

  it('instruye eficiencia de herramientas: paralelizar tool calls independientes y no re-consultar lo ya visto (Fase 2)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Eficiencia de herramientas');
    expect(CHAT_SYSTEM_PROMPT).toContain('invócalas TODAS JUNTAS en el mismo paso, en paralelo');
    expect(CHAT_SYSTEM_PROMPT).toContain('reutiliza los resultados que ya te devolvieron las herramientas');
    expect(CHAT_SYSTEM_PROMPT).toContain('NO RE-CONSULTES lo que ya viste');
    expect(CHAT_SYSTEM_PROMPT).toContain('hazlo UNA sola vez al final, nunca tras cada paso');
  });
});

describe('CHAT_MAX_STEPS y telemetría del turno (Fases 1 y 3)', () => {
  it('default del tope es 8 (variante B: arranca en 8, baja a 6 solo con datos de telemetría)', () => {
    expect(CHAT_MAX_STEPS).toBe(8);
  });

  it('marca truncated cuando el turno llegó al tope de pasos sin texto final (flujo legítimo cortado)', () => {
    const telemetry = evaluateChatTurn({ steps: 8, maxSteps: 8, toolCalls: 3, text: '', finishReason: 'stop' });
    expect(telemetry.truncated).toBe(true);
    expect(telemetry.steps).toBe(8);
    expect(telemetry.toolCalls).toBe(3);
    expect(telemetry.textLength).toBe(0);
  });

  it('no marca truncated si el turno terminó con respuesta final aunque haya usado todos los pasos', () => {
    const telemetry = evaluateChatTurn({ steps: 8, maxSteps: 8, toolCalls: 5, text: 'Listo, quedó registrado.' });
    expect(telemetry.truncated).toBe(false);
    expect(telemetry.textLength).toBeGreaterThan(0);
  });

  it('no marca truncated si el turno terminó antes del tope (flujo corto natural)', () => {
    const telemetry = evaluateChatTurn({ steps: 4, maxSteps: 8, toolCalls: 2, text: '', finishReason: 'tool-calls' });
    expect(telemetry.truncated).toBe(false);
  });
});

describe('tools de monitoreo GA4', () => {
  const mapping = {
    propertyAlias: 'Tienda principal',
    organizationId: 'org-1',
    ga4PropertyId: '123',
    measurementId: 'G-TEST',
    timezone: 'America/Lima',
    isDefault: true,
    state: 'active' as const,
    lastCollectedAt: new Date(),
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  } satisfies Ga4PropertyMapping;

  it('consulta las vistas GA4 y rechaza aliases fuera de la selección autorizada', async () => {
    const deps = {
      listMappings: vi.fn().mockResolvedValue([mapping]),
      buildOverview: vi.fn().mockResolvedValue([{ propertyAlias: mapping.propertyAlias }]),
      buildHealth: vi.fn().mockResolvedValue({ propertyAlias: mapping.propertyAlias, events: [] }),
      buildTrend: vi.fn(),
      buildEventCount: vi.fn().mockResolvedValue({ totalCount: 7 }),
      buildMetrics: vi.fn().mockResolvedValue({ totalSessions: 12 }),
      buildSegmentation: vi.fn(),
    } as unknown as MonitoringToolDeps;
    const tools = buildMonitoringTools([{ propertyAlias: mapping.propertyAlias, role: 'viewer' }], [mapping.propertyAlias], deps);
    const query = (tools.monitoring_query as unknown as { execute: (input: unknown, options?: unknown) => Promise<unknown> }).execute;

    const data = await query({
      queryType: 'metric_count',
      propertyAlias: mapping.propertyAlias,
      dateRange: 'today',
    });
    expect(data).toMatchObject({ queryType: 'metric_count', data: { totalSessions: 12 } });
    expect(deps.buildMetrics).toHaveBeenCalledOnce();

    await expect(
      query({ queryType: 'health_status', propertyAlias: 'Otra propiedad', dateRange: 'today' })
    ).resolves.toEqual({ error: 'No tienes acceso de monitoreo a la propiedad "Otra propiedad".' });
    expect(deps.buildOverview).not.toHaveBeenCalled();
  });

  it('devuelve un error explícito cuando falta la propiedad en una consulta que no puede mezclar propiedades', async () => {
    const deps = {
      listMappings: vi.fn().mockResolvedValue([]),
      buildOverview: vi.fn(),
      buildHealth: vi.fn(),
      buildTrend: vi.fn(),
      buildEventCount: vi.fn(),
      buildMetrics: vi.fn(),
      buildSegmentation: vi.fn(),
    } as unknown as MonitoringToolDeps;
    const tools = buildMonitoringTools(
      [
        { propertyAlias: 'Una', role: 'viewer' },
        { propertyAlias: 'Dos', role: 'viewer' },
      ],
      ['Una', 'Dos'],
      deps
    );
    const query = (tools.monitoring_query as unknown as { execute: (input: unknown, options?: unknown) => Promise<unknown> }).execute;

    await expect(query({ queryType: 'metric_count', dateRange: 'today' })).resolves.toEqual({
      error: 'Indica la propiedad que quieres consultar.',
    });
  });
});

describe('runChatTurn', () => {
  it('resuelve el modelo del usuario y llama a streamText con el system prompt', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'agrega un tag de GA4' }] }, deps);
    await collectChatResult(stream);

    expect(deps.getModelForUser).toHaveBeenCalledWith('u1');
    expect(deps.streamText).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fake-model', system: CHAT_SYSTEM_PROMPT, stopWhen: [expect.any(Function), expect.any(Function)] })
    );
  });

  it('manda la hora de envío del mensaje del asistente (metadata.sentAt) — pedido explícito, mostrada bajo la burbuja en el frontend', async () => {
    const deps = fakeDeps();
    const before = Date.now();

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    const reader = stream.getReader();
    const chunks: UIMessageChunk[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const after = Date.now();

    const withMetadata = chunks.filter(
      (c): c is Extract<UIMessageChunk, { type: 'start' | 'finish' | 'message-metadata' }> =>
        (c.type === 'start' || c.type === 'finish' || c.type === 'message-metadata') &&
        'messageMetadata' in c &&
        c.messageMetadata != null
    );
    expect(withMetadata.length).toBeGreaterThan(0);
    for (const chunk of withMetadata) {
      const sentAt = (chunk.messageMetadata as { sentAt?: number }).sentAt;
      expect(sentAt).toBeGreaterThanOrEqual(before);
      expect(sentAt).toBeLessThanOrEqual(after);
    }
  });

  it('nunca reenvía las partes de razonamiento de un modelo que piensa (bug real reportado por el usuario: un modelo con chain-of-thought, ej. Nemotron vía OpenRouter, hacía que el cliente (@ai-sdk/react) se colgara con "Cannot read properties of undefined (reading \'startsWith\')" al procesar reasoning-*; el chat nunca las muestra, ver messageText() en chat-panel.tsx)', async () => {
    const deps = fakeDeps({
      streamText: vi.fn().mockImplementation(() => ({
        fullStream: fakeFullStream([
          { type: 'reasoning-start', id: 'r1' },
          { type: 'reasoning-delta', id: 'r1', text: 'pensando...' },
          { type: 'reasoning-end', id: 'r1' },
          ...fakeTextParts('listo'),
        ]),
      })),
    });

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    const reader = stream.getReader();
    const chunks: UIMessageChunk[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }

    expect(chunks.some((c) => c.type.startsWith('reasoning'))).toBe(false);
    const text = chunks
      .filter((c): c is Extract<UIMessageChunk, { type: 'text-delta' }> => c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('listo');
  });

  it('nunca deja gtm_publish_version/gtm_rollback_to_version en el set de tools del modelo', async () => {
    const deps = fakeDeps();

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'publícalo ya' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(Object.keys(callArgs.tools ?? {})).toEqual(['chat_report_process', 'gtm_create_tag']);
  });

  it('manda la hora de cada paso para la tarjeta de proceso (metadata.stepTimes)', async () => {
    const deps = fakeDeps({
      streamText: vi.fn().mockImplementation(() => ({
        fullStream: fakeFullStream([
          { type: 'tool-call', toolCallId: 'call-0', toolName: 'gtm_create_tag', input: {}, dynamic: true },
          { type: 'tool-result', toolCallId: 'call-0', toolName: 'gtm_create_tag', input: {}, output: { ok: true }, dynamic: true },
        ]),
      })) as unknown as ChatTurnDeps['streamText'],
    });

    const reader = (await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps)).getReader();
    const metadata: unknown[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === 'message-metadata') metadata.push(value.messageMetadata);
    }

    expect(metadata).toContainEqual({ stepTimes: { 'call-0': expect.any(Number) } });
  });

  it('devuelve el texto y los resultados de tool calls del turno', async () => {
    const deps = fakeDeps({
      streamText: vi.fn().mockImplementation(() => ({
        fullStream: fakeFullStream([
          ...fakeTextParts('Creé el tag X'),
          { type: 'tool-call', toolCallId: 'call-0', toolName: 'gtm_create_tag', input: {}, dynamic: true },
          { type: 'tool-result', toolCallId: 'call-0', toolName: 'gtm_create_tag', input: {}, output: { ok: true }, dynamic: true },
        ]),
      })) as unknown as ChatTurnDeps['streamText'],
    });

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    const result = await collectChatResult(stream);

    expect(result.text).toBe('Creé el tag X');
    expect(result.toolResults).toEqual([{ toolName: 'gtm_create_tag', input: {}, output: { ok: true } }]);
  });

  it('un error crudo del SDK del modelo (ej. API key inválida) llega dentro del stream con un mensaje legible, nunca el detalle interno', async () => {
    const deps = fakeDeps({
      streamText: vi.fn().mockImplementation(() => ({
        fullStream: streamFromAsyncGenerator(
          (async function* () {
            yield { type: 'start' };
            // streamText reporta un fallo del proveedor como una PARTE 'error'
            // del stream, nunca tirando la excepción — el propio generador
            // sigue bien comportado, mismo criterio que documenta `onError`.
            yield { type: 'error', error: new Error('401 Incorrect API key provided') };
          })()
        ),
      })) as unknown as ChatTurnDeps['streamText'],
    });

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    const result = await collectChatResult(stream);

    expect(result.errorText).toBe('No se pudo obtener respuesta del modelo de IA, revisa la conexión en Ajustes.');
  });

  it('pedido explícito: con solo un mensaje de usuario (primer turno) y un dominio guardado, el system prompt pide confirmarlo; con historial previo del asistente, ya no', async () => {
    const orgId = `org-first-turn-${Math.random()}`;
    const userId = `user-first-turn-${Math.random()}`;
    const alias = `prop-first-turn-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: orgId, userId, role: 'member', createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias,
      accountId: `a-${alias}`,
      containerId: `c-${alias}`,
      credentialsRef: 'r',
      organizationId: orgId,
      baseUrl: 'https://sitio-web.com',
    });
    await grantPropertyAccess(alias, orgId, userId, 'viewer');

    const deps = fakeDeps();
    const stream1 = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        activePropertyAliases: [alias],
        messages: [{ role: 'user', content: 'hola' }],
      },
      deps
    );
    await collectChatResult(stream1);
    const [[firstTurnCall]] = vi.mocked(deps.streamText).mock.calls;
    expect(firstTurnCall.system).toContain('Este es tu primer mensaje en esta conversación');

    vi.mocked(deps.streamText).mockClear();
    const stream2 = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        activePropertyAliases: [alias],
        messages: [
          { role: 'user', content: 'hola' },
          { role: 'assistant', content: 'listo, ¿en qué te ayudo?' },
          { role: 'user', content: 'trackea el CTA del header' },
        ],
      },
      deps
    );
    await collectChatResult(stream2);
    const [[laterTurnCall]] = vi.mocked(deps.streamText).mock.calls;
    expect(laterTurnCall.system).not.toContain('Este es tu primer mensaje en esta conversación');
  });

  it('hallazgo real (2026-09-15, reportado por el usuario): si el primer mensaje del usuario ya trae la URL, runChatTurn no pide confirmarla', async () => {
    const orgId = `org-url-given-${Math.random()}`;
    const userId = `user-url-given-${Math.random()}`;
    const alias = `prop-url-given-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: orgId, userId, role: 'member', createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias,
      accountId: `a-${alias}`,
      containerId: `c-${alias}`,
      credentialsRef: 'r',
      organizationId: orgId,
      baseUrl: 'https://sitio-web.com',
    });
    await grantPropertyAccess(alias, orgId, userId, 'viewer');

    const deps = fakeDeps();
    const stream = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        activePropertyAliases: [alias],
        messages: [
          { role: 'user', content: 'El botón Comenzar a estudiar cuando le hacen clic. Está en https://sitio-web.com/.' },
        ],
      },
      deps
    );
    await collectChatResult(stream);
    const [[call]] = vi.mocked(deps.streamText).mock.calls;
    expect(call.system).not.toContain('Este es tu primer mensaje en esta conversación');
  });
});

describe('CHAT_SYSTEM_PROMPT — SDK de tracking compartido (window.tracker)', () => {
  it('instruye llamar a gtm_ensure_tracking_sdk_installed antes del primer tag de tracking, sin inventar una URL', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('gtm_ensure_tracking_sdk_installed');
    expect(CHAT_SYSTEM_PROMPT).toContain('nunca inventes ni adivines una URL para el tag de instalación');
  });

  it('describe el contrato window.tracker.registerEvent con un ejemplo sin chequeo de document.readyState (GTM ya lo resuelve vía su propio trigger)', () => {
    const exampleStart = CHAT_SYSTEM_PROMPT.indexOf('(function() {');
    const exampleEnd = CHAT_SYSTEM_PROMPT.indexOf('})();', exampleStart) + '})();'.length;
    expect(exampleStart).toBeGreaterThan(-1);
    const example = CHAT_SYSTEM_PROMPT.slice(exampleStart, exampleEnd);

    expect(example).toContain('window.tracker.registerEvent({ /* EventConfig */ });');
    expect(example).not.toContain('document.readyState');
    expect(example).not.toContain('DOMContentLoaded');
    expect(example).not.toContain('use strict');
    // La explicación de POR QUÉ se omite sí puede nombrar esos términos —
    // solo el ejemplo de código en sí tiene que quedar libre de ellos.
    expect(CHAT_SYSTEM_PROMPT).toContain('sin chequeo de document.readyState/DOMContentLoaded');
    // El porqué es el buzón del tag del SDK, no una guardia del backend.
    expect(CHAT_SYSTEM_PROMPT).toContain('buzón de arranque');
    expect(CHAT_SYSTEM_PROMPT).not.toContain('guardia de registro diferido');
  });

  it('lista las fuentes reales de ParameterSource y aclara explícitamente que "Data Layer" no es una de ellas', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('postMessageData');
    expect(CHAT_SYSTEM_PROMPT).toContain('httpResponseData');
    expect(CHAT_SYSTEM_PROMPT).toContain('No existe una fuente de "Data Layer"');
  });

  it('instruye correr Preview 1 (browser_preview_event_config) antes de gtm_create_tag, y corregir/reintentar si passed:false en vez de crear el tag igual', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('browser_preview_event_config');
    const previewIndex = CHAT_SYSTEM_PROMPT.indexOf('browser_preview_event_config');
    const createTagIndex = CHAT_SYSTEM_PROMPT.indexOf('gtm_create_tag', previewIndex);
    expect(createTagIndex).toBeGreaterThan(previewIndex);
    expect(CHAT_SYSTEM_PROMPT).toContain('Si devuelve passed: false, no crees el tag todavía');
    expect(CHAT_SYSTEM_PROMPT).toContain(
      'Nunca crees un tag en GTM con un EventConfig que no pasó esta validación primero'
    );
  });

  it('instruye guardar el EventConfig dentro de qaSpec.eventConfig al registrar el pending item, para el botón de preview manual', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('incluye ese mismo EventConfig como campo eventConfig dentro de qaSpec');
  });
});

describe('CHAT_SYSTEM_PROMPT — reutilizar datos ya dados, nunca re-preguntar ni pedir credenciales', () => {
  it('instruye no re-preguntar/confirmar un dato que el usuario ya dio explícito (dominio, propiedad, evento, parámetros, ubicación, interacción)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('No preguntes "¿confirmas?", "¿es correcto?" ni "¿prefieres otro...?" sobre un dato que ya te dieron');
  });

  it('instruye nunca pedirle al usuario un accessToken/accountId/credencial OAuth — la credencial es plumbing server-side, y traduce el error a lenguaje no técnico', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('nunca le pidas al usuario un accessToken, accountId, ni ninguna credencial');
    expect(CHAT_SYSTEM_PROMPT).toContain('La conexión con Google Tag Manager no está disponible en este momento.');
  });

  it('instruye no reiniciar el proceso de conexión ni volver a pedir elegir la propiedad en medio de una tarea', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('No reinicies el proceso de conexión');
  });
});

describe('CHAT_SYSTEM_PROMPT — cómo hablarle al usuario (traducir todo a lenguaje no técnico)', () => {
  it('instruye que la respuesta final nunca cruce vocabulario técnico, aunque el razonamiento interno sí lo use', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Ese vocabulario nunca cruza a lo que el usuario lee');
    expect(CHAT_SYSTEM_PROMPT).toContain('qué encontraste, qué configuraste, qué se va a medir, si quedó listo');
  });

  it('lista traducciones concretas de términos técnicos (selector, innerText, EventConfig, dataLayer, tag/trigger, credenciales)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('innerText → "el texto del botón"');
    expect(CHAT_SYSTEM_PROMPT).toContain('EventConfig → "la configuración del seguimiento"');
    expect(CHAT_SYSTEM_PROMPT).toContain('GOOGLE_SERVICE_ACCOUNT_JSON/Service Account/OAuth/accessToken/variable de entorno/backend/API/nombres de herramientas (gtm_*/browser_*) → nunca los menciones');
  });

  it('antipatrón real de esta sesión (error de credencial de GTM) tiene su patrón correcto exacto, palabra por palabra', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('4) Una herramienta de GTM falla por un problema de configuración/credencial:');
    expect(CHAT_SYSTEM_PROMPT).toContain(
      '✅ PATRÓN (obligatorio, palabra por palabra): "La conexión con Google Tag Manager no está disponible en este momento."'
    );
  });

  it('da 4 pares de antipatrón/patrón basados en fallas reales de esta conversación (elemento encontrado, tag creado, patrón repetido, error de credencial)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Antipatrones (PROHIBIDO responder así) vs. patrones (así tiene que responder siempre)');
    expect(CHAT_SYSTEM_PROMPT).toContain('1) Encontraste el elemento pero no pudiste terminar de configurarlo');
    expect(CHAT_SYSTEM_PROMPT).toContain('2) Ya quedó todo creado y registrado para QA:');
    expect(CHAT_SYSTEM_PROMPT).toContain('3) El elemento encontrado forma parte de un patrón que se repite');
    // Los antipatrones citan el texto real y prohibido que dio el chat en vivo — nunca deben aparecer así en una respuesta real.
    expect(CHAT_SYSTEM_PROMPT).toContain('❌ ANTIPATRÓN (prohibido)');
  });

  it('pedido explícito ("mejora los antipatrones/patrones/reglas"): agrega 3 pares más, proactivos, para otros momentos del flujo con el mismo riesgo (elemento ambiguo, QA bloqueada, contrato cruzado entre 2 propiedades)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('5) El elemento que describió el usuario es ambiguo');
    expect(CHAT_SYSTEM_PROMPT).toContain('6) La validación posterior (QA) no pudo confirmar automáticamente');
    expect(CHAT_SYSTEM_PROMPT).toContain('7) El pedido cruza dos propiedades');
    // El patrón del contrato cruzado nunca muestra el formato técnico "Emisor, Receptor, Evento, Parámetros, Mecanismo".
    const contractPatternIndex = CHAT_SYSTEM_PROMPT.indexOf('✅ PATRÓN (obligatorio): "Vas a medir la compra');
    expect(contractPatternIndex).toBeGreaterThan(-1);
    const contractPatternEnd = CHAT_SYSTEM_PROMPT.indexOf('Traduce siempre estos términos');
    const contractPatternText = CHAT_SYSTEM_PROMPT.slice(contractPatternIndex, contractPatternEnd);
    expect(contractPatternText).not.toContain('Emisor:');
    expect(contractPatternText).not.toContain('Mecanismo:');
  });

  it('da un chequeo obligatorio de 6 puntos que hay que pasar antes de mandar cualquier respuesta', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Chequeo obligatorio ANTES de mandar cualquier respuesta');
    expect(CHAT_SYSTEM_PROMPT).toContain('¿Coincide con alguno de los 9 antipatrones de arriba?');
  });

  describe('hallazgo real 2026-09-16 (verificado en vivo con logs reales): el chat afirmó que browser_preview_event_config pasó cuando en realidad devolvió passed: false', () => {
    it('agrega el caso 9, con la cita exacta de la respuesta incorrecta que dio el chat en esa sesión', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain('9) Nunca afirmes que algo se verificó/funciona/quedó registrado');
      expect(CHAT_SYSTEM_PROMPT).toContain(
        '❌ ANTIPATRÓN (prohibido, falla real de esta sesión: browser_preview_event_config devolvió passed: false por un timeout, sin ningún reintento exitoso posterior): "La verificación automática del seguimiento del botón \'Tomar el examen\' encontró que el evento se registró correctamente."'
      );
      expect(CHAT_SYSTEM_PROMPT).toContain('Un resultado con passed: false NUNCA se convierte en un "funciona correctamente" en tu respuesta');
    });

    it('refuerza la sección Preview 1 para que la respuesta final siempre refleje el resultado real de la última llamada', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain(
        'La respuesta final al usuario SIEMPRE tiene que reflejar el resultado real de la ÚLTIMA llamada a Preview 1 de este turno'
      );
      expect(CHAT_SYSTEM_PROMPT).toContain('Nunca afirmes que el evento "se registró", "funciona" o quedó "verificado" si esa última llamada no devolvió passed: true');
    });

    it('suma el punto 5 al chequeo obligatorio, sobre afirmar resultados sin confirmación real', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain(
        '5. ¿Afirma que algo se verificó/funciona/quedó registrado sin que la ÚLTIMA llamada real a la herramienta correspondiente (Preview 1, QA, cualquier validación) lo haya confirmado?'
      );
    });
  });

  it('pedido explícito 2026-09-16 ("Si sabes a que me referia no?"): agrega el caso 8, texto GENERADO que concatena dos ideas con un guion (mismo criterio que el patrón "Texto A - Texto B" del skill ui-component, hasta ahora solo auditado contra copy estático)', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('8) Nunca concatenes dos ideas completas');
    expect(CHAT_SYSTEM_PROMPT).toContain('❌ ANTIPATRÓN (prohibido): "El seguimiento quedó creado - ya puedes revisarlo en Pendientes."');
    expect(CHAT_SYSTEM_PROMPT).toContain('✅ PATRÓN (obligatorio): "El seguimiento quedó creado. Ya puedes revisarlo en Pendientes."');
    expect(CHAT_SYSTEM_PROMPT).toContain('¿Concatena dos ideas completas con un guion, una raya o con dos puntos en una misma oración');
  });

  it('pedido explícito 2026-09-16 ("Tampoco debe usar \':\', debe ser un texto narrativo fluido"): el caso 8 también prohíbe la fusión con dos puntos, no solo con guion', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('o con dos puntos en una misma oración. La respuesta es narrativa fluida, no etiqueta + valor');
    expect(CHAT_SYSTEM_PROMPT).toContain('"Resultado: el seguimiento quedó creado y ya puedes revisarlo en Pendientes."');
  });

  it('da ejemplos completos de respuesta correcta (con y sin bloqueo de conexión) sin ningún detalle técnico', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('Encontré el botón «Comenzar a estudiar» en la sección principal de la página.');
    expect(CHAT_SYSTEM_PROMPT).toContain('Entra a **Pendientes**.');
  });

  it('pedido explícito ("usa viñetas, separa párrafos, numeración... porque un párrafo largo es confuso"): instruye estructurar la respuesta con Markdown en vez de un párrafo largo', () => {
    expect(CHAT_SYSTEM_PROMPT).toContain('nunca un párrafo largo y denso');
    expect(CHAT_SYSTEM_PROMPT).toContain('viñetas cuando hay 2 o más elementos relacionados');
    expect(CHAT_SYSTEM_PROMPT).toContain('lista numerada cuando el orden importa');
  });

  describe('pedido explícito ("REGLAS PARA DESCUBRIMIENTO, SELECTORES Y RESPUESTAS"): primero la sección, después el elemento', () => {
    it('instruye revisar siempre el campo section de browser_find_element antes de construir el selector final', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain('Primero la sección, después el elemento');
      expect(CHAT_SYSTEM_PROMPT).toContain(
        'cada candidato que devuelve browser_find_element trae, además del elemento en sí, un campo section'
      );
      expect(CHAT_SYSTEM_PROMPT).toContain('Nunca te quedes solo con el elemento aislado');
    });

    it('la lista de prioridad de selectores queda más granular (suma "combinación de atributos" y "contexto de sección + elemento" como pasos propios, antes faltaban)', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain('combinación de atributos cuando ninguno solo alcanza para ser único');
      expect(CHAT_SYSTEM_PROMPT).toContain('contexto de sección + elemento (el campo section que devuelve browser_find_element');
      expect(CHAT_SYSTEM_PROMPT).toContain('índice del DOM (nth-child/nth-of-type) SOLO como último recurso');
    });

    it('da un checklist propio de validación del selector (distinto del chequeo general de la configuración), 5 puntos', () => {
      expect(CHAT_SYSTEM_PROMPT).toContain('Validación del selector. Antes de darlo por bueno');
      expect(CHAT_SYSTEM_PROMPT).toContain('¿Identifica al elemento correcto, el que el usuario realmente pidió?');
      expect(CHAT_SYSTEM_PROMPT).toContain('¿Corresponde a la sección que devolvió browser_find_element (section), no a un contenedor distinto?');
      expect(CHAT_SYSTEM_PROMPT).toContain('¿Evita depender de nth-child/nth-of-type salvo que sea realmente el último recurso disponible?');
    });

    it('los antipatrones de exposición técnica (selector crudo, credencial) ya cubrían los ejemplos del documento del usuario — sin cambios necesarios ahí', () => {
      // Mismo antipatrón 1)/4) ya verificado en otros tests de este archivo — esta prueba solo confirma que siguen presentes sin haberlos duplicado.
      expect(CHAT_SYSTEM_PROMPT).toContain('1) Encontraste el elemento pero no pudiste terminar de configurarlo');
      expect(CHAT_SYSTEM_PROMPT).toContain('4) Una herramienta de GTM falla por un problema de configuración/credencial');
    });
  });

  it('hallazgo real (2026-09-15, verificado en vivo: con todo el detalle técnico de las reglas de ingeniería de tracking en el medio, la regla de lenguaje simple se diluía) — repite la regla como chequeo final, justo antes del recordatorio de alcance (el último párrafo del prompt), no arriba con el resto de las reglas', () => {
    const howToTalkIndex = CHAT_SYSTEM_PROMPT.indexOf('Cómo hablarle al usuario');
    const finalReminderIndex = CHAT_SYSTEM_PROMPT.indexOf('Último recordatorio sobre CÓMO responder');
    const scopeReminderIndex = CHAT_SYSTEM_PROMPT.lastIndexOf('Recordatorio final');
    expect(howToTalkIndex).toBeGreaterThan(-1);
    expect(finalReminderIndex).toBeGreaterThan(howToTalkIndex);
    // Va justo antes del recordatorio de alcance (ai.guardrail.test.ts ya prueba que ESE es el párrafo final del prompt).
    expect(scopeReminderIndex).toBeGreaterThan(finalReminderIndex);
  });
});

describe('buildSystemPrompt', () => {
  it('sin propiedades accesibles, devuelve el prompt estático sin cambios', () => {
    expect(buildSystemPrompt([])).toBe(CHAT_SYSTEM_PROMPT);
  });

  it('con propiedades accesibles pero ninguna elegida (activePropertyAliases ausente), devuelve el prompt estático sin cambios', () => {
    const prompt = buildSystemPrompt([
      { propertyAlias: 'sitio-web', role: 'editor' },
      { propertyAlias: 'landing-promo', role: 'viewer' },
    ]);

    expect(prompt).toBe(CHAT_SYSTEM_PROMPT);
  });

  it('con propiedades elegidas explícitamente, las lista con su rol y agrega la regla de no tocar otras', () => {
    const prompt = buildSystemPrompt(
      [
        { propertyAlias: 'sitio-web', role: 'editor' },
        { propertyAlias: 'landing-promo', role: 'viewer' },
        { propertyAlias: 'otra-no-elegida', role: 'editor' },
      ],
      ['sitio-web', 'landing-promo']
    );

    expect(prompt).toContain(CHAT_SYSTEM_PROMPT);
    expect(prompt).toContain('- sitio-web (tu rol: editor)');
    expect(prompt).toContain('- landing-promo (tu rol: viewer)');
    expect(prompt).not.toContain('otra-no-elegida');
    expect(prompt).toContain('No toques ninguna otra propiedad');
  });

  it('con dominio guardado, lo lista junto al rol y le dice al modelo que lo use por defecto', () => {
    const prompt = buildSystemPrompt(
      [
        { propertyAlias: 'sitio-web', role: 'editor', baseUrl: 'https://sitio-web.com' },
        { propertyAlias: 'landing-promo', role: 'viewer', baseUrl: null },
      ],
      ['sitio-web', 'landing-promo']
    );

    expect(prompt).toContain('- sitio-web (tu rol: editor, dominio: https://sitio-web.com)');
    // Sin dominio guardado (propiedad conectada antes de este campo), no inventa ninguno.
    expect(prompt).toContain('- landing-promo (tu rol: viewer)');
    expect(prompt).not.toContain('landing-promo (tu rol: viewer, dominio');
    expect(prompt).toContain('usa el dominio de la propiedad listado arriba por defecto, sin preguntarlo');
  });

  it('pedido explícito: en el primer turno, con algún dominio guardado, le pide al modelo confirmarlo con el usuario antes de seguir', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', baseUrl: 'https://sitio-web.com' }],
      ['sitio-web'],
      undefined,
      true
    );

    expect(prompt).toContain('Este es tu primer mensaje en esta conversación');
    expect(prompt).toContain('pregúntale al usuario si vas a trabajar sobre el/los dominio(s) listados arriba');
  });

  it('hallazgo real (2026-09-15, reportado por el usuario): si el primer mensaje ya trae una URL completa, no pregunta el dominio de nuevo', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', baseUrl: 'https://sitio-web.com' }],
      ['sitio-web'],
      undefined,
      true,
      undefined,
      undefined,
      'El botón Comenzar a estudiar cuando le hacen clic. Está en https://sitio-web.com/.'
    );

    expect(prompt).not.toContain('Este es tu primer mensaje en esta conversación');
  });

  it('sin ninguna URL en el primer mensaje, sigue preguntando el dominio (caso que motivó el pedido original)', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', baseUrl: 'https://sitio-web.com' }],
      ['sitio-web'],
      undefined,
      true,
      undefined,
      undefined,
      'El botón Comenzar a estudiar cuando le hacen clic, en el hero'
    );

    expect(prompt).toContain('Este es tu primer mensaje en esta conversación');
  });

  it('no repite la pregunta de confirmación en turnos posteriores de la misma conversación', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', baseUrl: 'https://sitio-web.com' }],
      ['sitio-web'],
      undefined,
      false
    );

    expect(prompt).not.toContain('Este es tu primer mensaje en esta conversación');
  });

  it('en el primer turno pero SIN ningún dominio guardado, no pide confirmar nada (no hay qué confirmar)', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', baseUrl: null }],
      ['sitio-web'],
      undefined,
      true
    );

    expect(prompt).not.toContain('Este es tu primer mensaje en esta conversación');
  });

  it('ignora aliases elegidos que no están entre las accesibles — nunca confía en el array tal cual', () => {
    const prompt = buildSystemPrompt([{ propertyAlias: 'sitio-web', role: 'editor' }], ['propiedad-ajena']);

    expect(prompt).toBe(CHAT_SYSTEM_PROMPT);
  });

  it('con descripción guardada en la propiedad (Knowledge), la lista junto al rol', () => {
    const prompt = buildSystemPrompt(
      [{ propertyAlias: 'sitio-web', role: 'editor', description: 'Tienda de muebles online.' }],
      ['sitio-web']
    );

    expect(prompt).toContain('- sitio-web (tu rol: editor, sobre esta propiedad: Tienda de muebles online.)');
  });

  describe('Knowledge — vocabulario global de eventos/parámetros', () => {
    it('sin knowledge, no agrega ningún bloque de vocabulario', () => {
      const prompt = buildSystemPrompt([{ propertyAlias: 'sitio-web', role: 'editor' }], ['sitio-web']);

      expect(prompt).not.toContain('Vocabulario de eventos y parámetros');
    });

    it('con eventos y parámetros cargados (sin asociar), los lista en bloques separados', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            { id: '1', name: 'purchase', description: 'compra confirmada', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [
            { id: '2', name: 'value', description: 'monto en la moneda local', type: null, protectedForEcommerce: false },
          ],
        }
      );

      expect(prompt).toContain('Vocabulario de eventos y parámetros de esta organización');
      expect(prompt).toContain('Eventos:\n- purchase: compra confirmada');
      expect(prompt).toContain('Parámetros disponibles en la organización (para reusar en eventos nuevos):\n- value: monto en la moneda local');
    });

    it('un parámetro con tipo lo muestra entre paréntesis, en español, junto al nombre', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [],
          parameters: [
            { id: '2', name: 'value', description: 'monto en la moneda local', type: 'currency', protectedForEcommerce: false },
          ],
        }
      );

      expect(prompt).toContain('Parámetros disponibles en la organización (para reusar en eventos nuevos):\n- value (moneda): monto en la moneda local');
    });

    it('con solo eventos (sin parámetros globales cargados), no agrega la sección de parámetros disponibles', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            { id: '1', name: 'purchase', description: 'compra confirmada', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [],
        }
      );

      expect(prompt).toContain('Eventos:\n- purchase: compra confirmada');
      expect(prompt).not.toContain('Parámetros disponibles');
    });

    it('un evento con parámetros asociados los lista debajo, separados por punto y coma', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            {
              id: '1',
              name: 'purchase',
              description: 'compra confirmada',
              protectionLevel: 'custom',
              parameters: [
                { id: '2', name: 'value', description: 'monto en la moneda local', type: 'currency', protectedForEcommerce: false, isOptional: false },
                { id: '3', name: 'currency', description: 'código ISO de moneda', type: 'text', protectedForEcommerce: false, isOptional: false },
              ],
            },
          ],
          parameters: [
            { id: '2', name: 'value', description: 'monto en la moneda local', type: 'currency', protectedForEcommerce: false },
            { id: '3', name: 'currency', description: 'código ISO de moneda', type: 'text', protectedForEcommerce: false },
          ],
        }
      );

      expect(prompt).toContain(
        '- purchase: compra confirmada\n  Parámetros: value (moneda): monto en la moneda local; currency (texto): código ISO de moneda'
      );
    });

    it('un parámetro opcional para ese evento suma "opcional" junto al tipo', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            {
              id: '1',
              name: 'generate_lead',
              description: 'generó un lead',
              protectionLevel: 'standard',
              parameters: [
                { id: '2', name: 'value', description: 'valor estimado', type: 'currency', protectedForEcommerce: false, isOptional: true },
              ],
            },
          ],
          parameters: [],
        }
      );

      expect(prompt).toContain('value (moneda, opcional): valor estimado');
    });

    it('un evento sin parámetros asociados no imprime la línea "Parámetros:" propia (aunque haya parámetros globales), pero marca "(sin parámetros)" para que el modelo sepa que no lleva ninguno', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            { id: '1', name: 'view_item', description: 'vio un producto', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [
            { id: '2', name: 'value', description: 'monto en la moneda local', type: null, protectedForEcommerce: false },
          ],
        }
      );

      expect(prompt).toContain('Eventos:\n- view_item: vio un producto (sin parámetros)\nParámetros disponibles');
    });

    it('recorta la frase de ejemplo SOLO en lo que se manda al chat, nunca en la base/panel (stripExampleSentence)', () => {
      expect(stripExampleSentence('Cuando un usuario intenta o logra iniciar sesión. Ejemplo: usuario inicia sesión con Google.')).toBe(
        'Cuando un usuario intenta o logra iniciar sesión.'
      );
      expect(stripExampleSentence('Click en un conjunto de elementos menú')).toBe('Click en un conjunto de elementos menú');

      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            {
              id: '1',
              name: 'login',
              description: 'Cuando un usuario intenta o logra iniciar sesión. Ejemplo: usuario inicia sesión con Google desde el header.',
              protectionLevel: 'standard',
              parameters: [],
            },
          ],
          parameters: [],
        }
      );

      expect(prompt).toContain('- login: Cuando un usuario intenta o logra iniciar sesión. (sin parámetros)\n');
      expect(prompt).not.toContain('Ejemplo:');
    });

    it('turno 2 en adelante nunca manda el catálogo de eventos, aunque haya Knowledge cargado (pedido explícito: "1 evento = 1 chat")', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        false,
        {
          events: [
            { id: '1', name: 'view_cart', description: 'vio el carrito', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [
            { id: '2', name: 'value', description: 'monto en la moneda local', type: null, protectedForEcommerce: false },
          ],
        }
      );

      expect(prompt).not.toContain('Eventos:');
      expect(prompt).not.toContain('view_cart');
      // La lista plana de parámetros (con descripción) se sigue mandando siempre, en cualquier turno.
      expect(prompt).toContain(
        'Parámetros disponibles en la organización (para reusar en eventos nuevos):\n- value: monto en la moneda local'
      );
    });

    it('turno 1 con selectedEventId (elegido en el formulario guiado) manda SOLO ese evento, completo y sin recortar la frase de ejemplo', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            {
              id: '1',
              name: 'purchase',
              description: 'Compra confirmada. Ejemplo: el usuario completa el checkout.',
              protectionLevel: 'custom',
              parameters: [
                { id: '3', name: 'value', description: 'monto', type: 'currency', protectedForEcommerce: false, isOptional: false },
              ],
            },
            { id: '2', name: 'newsletter_signup', description: 'se suscribió al newsletter', protectionLevel: 'standard', parameters: [] },
          ],
          parameters: [],
        },
        '1'
      );

      expect(prompt).toContain(
        'Eventos:\n- purchase: Compra confirmada. Ejemplo: el usuario completa el checkout.\n  Parámetros: value (moneda): monto'
      );
      // Nunca el resto del catálogo — solo el evento elegido, nunca los otros que no tienen nada que ver.
      expect(prompt).not.toContain('newsletter_signup');
    });

    it('turno 1 con selectedEventId que no matchea ningún evento no manda nada del catálogo (nunca cae al catálogo completo como fallback)', () => {
      const prompt = buildSystemPrompt(
        [{ propertyAlias: 'sitio-web', role: 'editor' }],
        ['sitio-web'],
        undefined,
        true,
        {
          events: [
            { id: '1', name: 'view_cart', description: 'vio el carrito', protectionLevel: 'custom', parameters: [] },
          ],
          parameters: [],
        },
        'id-que-no-existe'
      );

      expect(prompt).not.toContain('Vocabulario de eventos y parámetros');
      expect(prompt).not.toContain('view_cart');
    });

    it('el prompt siempre deja claro que la conversación construye un solo evento de tracking, incluso sin Knowledge cargado', () => {
      const prompt = buildSystemPrompt([{ propertyAlias: 'sitio-web', role: 'editor' }], ['sitio-web']);

      expect(prompt).toContain('Esta conversación construye un solo evento de tracking');
      expect(prompt).toContain('Nunca crees un segundo evento dentro de este mismo hilo');
    });
  });

  describe('roles de los contenedores (ARCHITECTURE.md 12.5)', () => {
    const accessible = [
      { propertyAlias: 'constructor', role: 'editor' as const },
      { propertyAlias: 'tracking', role: 'editor' as const },
      { propertyAlias: 'checkout', role: 'editor' as const },
    ];
    const role = (
      propertyAlias: string,
      roles: Array<'builder' | 'tracking'> | null,
      scope: { type: 'domain' | 'subdomain' | 'routes'; routes?: string[]; host?: string } = { type: 'domain' },
      receivesFrom: string[] = []
    ) => ({
      propertyAlias,
      roles: roles ?? [],
      confirmed: roles !== null,
      confirmedAt: roles ? '2026-12-05T00:00:00.000Z' : null,
      confirmedBy: roles ? 'persona@ejemplo.com' : null,
      scope: { type: scope.type, host: scope.host ?? 'sitio.com', routes: scope.routes ?? [] },
      receivesFrom,
    });

    it('lista constructor por dominio, constructor por rutas y tracking con sus relaciones', () => {
      const prompt = buildSystemPrompt(accessible, ['constructor', 'tracking', 'checkout'], [
        role('constructor', ['builder']),
        role('checkout', ['builder'], { type: 'routes', routes: ['/checkout', '/cuenta/*'] }),
        role('tracking', ['tracking'], { type: 'domain' }, ['constructor', 'checkout']),
      ]);

      expect(prompt).toContain('"constructor": constructor de todo sitio.com. Aquí van los eventos');
      expect(prompt).toContain('"checkout": constructor de las rutas /checkout, /cuenta/* de sitio.com');
      expect(prompt).toContain('"tracking": distribuidor de todo sitio.com, recibe eventos de "constructor", "checkout"');
      expect(prompt).toContain('gana el más específico: rutas, después subdominio, después dominio');
      expect(prompt).toContain('Para el QA usa una URL dentro del alcance del contenedor');
    });

    it('una propiedad constructor y tracking a la vez recibe de sí misma y lleva eventos y plataformas', () => {
      const prompt = buildSystemPrompt(accessible, ['constructor'], [role('constructor', ['builder', 'tracking'], { type: 'domain' }, ['constructor'])]);
      expect(prompt).toContain('"constructor": constructor y distribuidor de todo sitio.com, recibe eventos de sí misma');
      expect(prompt).toContain('puede ser la misma propiedad, si tiene los dos roles');
    });

    it('un subdominio se describe como tal', () => {
      const prompt = buildSystemPrompt(accessible, ['checkout'], [role('checkout', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' })]);
      expect(prompt).toContain('"checkout": constructor del subdominio shop.sitio.com');
    });

    it('confirmado sin roles es no gestionado', () => {
      const prompt = buildSystemPrompt(accessible, ['tracking'], [role('tracking', [])]);
      expect(prompt).toContain('"tracking": no gestionada');
    });

    it('un contenedor sin rol confirmado avisa que no se instala el SDK', () => {
      const prompt = buildSystemPrompt(accessible, ['constructor'], [role('constructor', null)]);
      expect(prompt).toContain('"constructor": rol sin confirmar. No instales el SDK');
    });

    it('solo lista las propiedades elegidas para la conversación', () => {
      const prompt = buildSystemPrompt(accessible, ['constructor'], [role('constructor', ['builder']), role('tracking', ['tracking'])]);
      expect(prompt).not.toContain('"tracking": tracking');
    });

    it('sin roles (undefined), no agrega nada', () => {
      const prompt = buildSystemPrompt(accessible, ['constructor', 'tracking']);
      expect(prompt).not.toContain('Roles de las propiedades');
    });
  });
});

/**
 * "Auditar el chat" (M3, plan de multitenancy) — restrictToolsToAccessibleProperties,
 * no exportado pero probado a través de runChatTurn/streamText.tools.
 */
describe('runChatTurn — filtro de propiedad por tool call', () => {
  async function setupUserWithAccess(): Promise<{
    userId: string;
    orgId: string;
    myAlias: string;
    otherAlias: string;
  }> {
    const orgId = `org-chat-${Math.random()}`;
    const userId = `user-chat-${Math.random()}`;
    const myAlias = `prop-mia-${Math.random()}`;
    const otherAlias = `prop-ajena-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: orgId, userId, role: 'member', createdAt: new Date() });
    await db.insert(gtmProperties).values([
      {
        alias: myAlias,
        accountId: `a-${myAlias}`,
        containerId: `c-${myAlias}`,
        credentialsRef: 'r',
        activeWorkspaceId: null,
        qaEnvironmentId: null,
        organizationId: orgId,
      },
      {
        alias: otherAlias,
        accountId: `a-${otherAlias}`,
        containerId: `c-${otherAlias}`,
        credentialsRef: 'r',
        activeWorkspaceId: null,
        qaEnvironmentId: null,
        organizationId: orgId,
      },
    ]);
    await grantPropertyAccess(myAlias, orgId, userId, 'editor');
    return { userId, orgId, myAlias, otherAlias };
  }

  function depsWithExecutableTool(
    execute: (args: unknown, options: unknown) => Promise<unknown>,
    propertyAlias: string
  ): ChatTurnDeps {
    return {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
      }),
      streamText: fakeStreamTextCallingTools([{ toolName: 'gtm_create_tag', args: { propertyAlias } }]),
    } as unknown as ChatTurnDeps;
  }

  it('deniega crear un tag con evento sin haber validado el Preview 1 en el turno (gate estructural)', async () => {
    // La regla "no crees un tag que no pasó la validación" era sólo del prompt
    // (auditoría 2026-09-19): ahora el wrapper la exige.
    const { userId, orgId } = await setupUserWithAccess();
    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'tag creado' }] });
    const deps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
      }),
      streamText: fakeStreamTextCallingTools([
        { toolName: 'gtm_create_tag', args: { propertyAlias: 'prop-mia', qaSpec: { interactions: [{ type: 'click', selector: '#comprar' }] } } },
      ]),
    } as unknown as ChatTurnDeps;

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'crea el tag del botón Comprar' }] },
      deps
    );
    const result = await collectChatResult(stream);

    expect(execute).not.toHaveBeenCalled();
    // El motivo viaja como error de la tool (el fake no siempre lo propaga al
    // texto final): lo que importa es que la tool NO se ejecutó.
    expect(result.toolResults?.[0]?.output).toMatchObject({ isError: true });
  });

  it('bloquea la ejecución de una tool cuyo propertyAlias no es accesible (editor+) para el usuario', async () => {
    const { userId, orgId, otherAlias } = await setupUserWithAccess();
    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar acá' }] });
    const deps = depsWithExecutableTool(execute, otherAlias);

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'toca otra propiedad' }] },
      deps
    );
    const result = await collectChatResult(stream);

    expect(execute).not.toHaveBeenCalled();
    expect(result.toolResults[0]?.output).toMatchObject({ isError: true });
  });

  it('con el alias mal escrito (slug/minúsculas), el rechazo nombra el alias real en vez de un "no tienes permiso" mudo', async () => {
    const { userId, orgId, myAlias } = await setupUserWithAccess();
    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar acá' }] });
    const deps = depsWithExecutableTool(execute, myAlias.replace(/-/g, ' '));

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'toca mi propiedad' }] },
      deps
    );
    const result = await collectChatResult(stream);

    expect(execute).not.toHaveBeenCalled();
    // JSON.stringify escapa las comillas internas del texto — se lee el texto
    // real del resultado, no el JSON serializado.
    const text = (result.toolResults[0]?.output as { content: Array<{ text: string }> }).content[0]?.text;
    expect(text).toContain(`El alias real es "${myAlias}"`);
  });

  it('deja ejecutar una tool sobre una propiedad donde el usuario sí tiene editor+', async () => {
    const orgId = `org-chat-${Math.random()}`;
    const userId = `user-chat-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
    await db
      .insert(member)
      .values({ id: `member-${userId}`, organizationId: orgId, userId, role: 'member', createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: 'prop-mia-2',
      accountId: 'a-prop-mia-2',
      containerId: 'c-prop-mia-2',
      credentialsRef: 'r',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: orgId,
    });
    await grantPropertyAccess('prop-mia-2', orgId, userId, 'editor');

    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
      }),
      streamText: fakeStreamTextCallingTools([{ toolName: 'gtm_create_tag', args: { propertyAlias: 'prop-mia-2' } }]),
    } as unknown as ChatTurnDeps;

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'toca prop-mia-2' }] },
      deps
    );
    await collectChatResult(stream);

    expect(execute).toHaveBeenCalledWith(
      { propertyAlias: 'prop-mia-2', credential: { source: 'service_account' } },
      {}
    );
  });

  /**
   * Regla de seguridad explícita del plan de Login con Google (mismo
   * principio que approvalRecordId, ver src/approval/store.ts): el `credential`
   * que termina viajando a la tool es SIEMPRE el que resuelve el servidor —
   * nunca el que el modelo haya podido incluir en su propia tool call.
   */
  it('sobrescribe cualquier credential que el modelo intente mandar en la tool call — nunca confía en el valor del modelo', async () => {
    const orgId = `org-chat-${Math.random()}`;
    const userId = `user-chat-${Math.random()}`;
    const alias = `prop-cred-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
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

    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    // Simula que el modelo (o un prompt adversarial) incluyó su propio
    // campo `credential` en la tool call — el wrapper tiene que ignorarlo
    // y usar el resuelto server-side de todos modos.
    const modelSuppliedCredential = { source: 'oauth', accessToken: 'token-inventado-por-el-modelo' };
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
      }),
      streamText: fakeStreamTextCallingTools([
        {
          toolName: 'gtm_create_tag',
          args: { propertyAlias: alias, workspaceId: 'ws-1', config: {}, credential: modelSuppliedCredential },
        },
      ]),
    } as unknown as ChatTurnDeps;

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'crea un tag' }] },
      deps
    );
    await collectChatResult(stream);

    expect(execute).toHaveBeenCalledWith(
      { propertyAlias: alias, workspaceId: 'ws-1', config: {}, credential: { source: 'service_account' } },
      {}
    );
  });

  /**
   * browser_request_manual_pick (selección visual asistida) — mismo
   * principio que `credential` arriba: `requestedBy` identifica quién pidió
   * el link de un solo uso (queda auditado en element_picks.requestedBy),
   * así que nunca puede venir del modelo. A diferencia de `credential`, acá
   * no importa que también viaje (es inofensivo, la tool ni lo usa) — lo
   * que importa es que `requestedBy` termine siendo SIEMPRE el userId real.
   */
  it('browser_request_manual_pick: sobrescribe requestedBy con el userId real, aunque el modelo mande otro — y alcanza con viewer+ (no muta GTM)', async () => {
    const orgId = `org-chat-${Math.random()}`;
    const userId = `user-chat-${Math.random()}`;
    const alias = `prop-pick-${Math.random()}`;
    await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
    await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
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
    // Solo viewer — a diferencia de gtm_create_tag (editor+ arriba), esta
    // tool no escribe nada en GTM.
    await grantPropertyAccess(alias, orgId, userId, 'viewer');

    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ browser_request_manual_pick: { description: 'selector visual', execute } }),
      }),
      streamText: fakeStreamTextCallingTools([
        {
          toolName: 'browser_request_manual_pick',
          args: {
            propertyAlias: alias,
            baseUrl: 'https://ejemplo.com',
            triggerType: 'click',
            purpose: 'discover',
            requestedBy: 'alguien-que-el-modelo-inventó',
          },
        },
      ]),
    } as unknown as ChatTurnDeps;

    const stream = await runChatTurn(
      { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'trackea el CTA del header' }] },
      deps
    );
    await collectChatResult(stream);

    expect(execute).toHaveBeenCalledWith(
      {
        propertyAlias: alias,
        baseUrl: 'https://ejemplo.com',
        triggerType: 'click',
        purpose: 'discover',
        // El gate genérico de propertyAlias también inyecta `credential`
        // (esta tool no lo usa, pero es inofensivo que viaje) — lo que
        // importa acá es que `requestedBy` haya quedado sobrescrito.
        credential: { source: 'service_account' },
        requestedBy: userId,
      },
      {}
    );
  });

  /**
   * Gap real encontrado en la auditoría: gtm_query_catalog/gtm_export_catalog
   * son las únicas dos tools con propertyAlias OPCIONAL y ANIDADO bajo
   * `filters` (ver src/mcp/server.ts) — sin este caso especial, pedir "el
   * catálogo de todas las propiedades" corría sin ningún filtro.
   */
  describe('gtm_query_catalog / gtm_export_catalog (propertyAlias opcional y anidado)', () => {
    function depsForCatalogTool(
      toolName: 'gtm_query_catalog' | 'gtm_export_catalog',
      execute: (args: unknown, options: unknown) => Promise<unknown>,
      callArgs: unknown
    ): ChatTurnDeps {
      return {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({ [toolName]: { description: 'catálogo', execute } }),
        }),
        streamText: fakeStreamTextCallingTools([{ toolName, args: callArgs }]),
      } as unknown as ChatTurnDeps;
    }

    it('bloquea gtm_query_catalog sin propertyAlias — cross-propiedad sin filtro', async () => {
      const { userId, orgId } = await setupUserWithAccess();
      const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'todas las filas' }] });
      const deps = depsForCatalogTool('gtm_query_catalog', execute, { filters: {} });

      const stream = await runChatTurn(
        {
          userId,
          activeOrganizationId: orgId,
          messages: [{ role: 'user', content: 'catálogo de todas las propiedades' }],
        },
        deps
      );
      const result = await collectChatResult(stream);

      expect(execute).not.toHaveBeenCalled();
      expect(result.toolResults[0]?.output).toMatchObject({ isError: true });
    });

    it('bloquea gtm_query_catalog con propertyAlias (anidado en filters) ajeno', async () => {
      const { userId, orgId, otherAlias } = await setupUserWithAccess();
      const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar' }] });
      const deps = depsForCatalogTool('gtm_query_catalog', execute, { filters: { propertyAlias: otherAlias } });

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'catálogo de otra propiedad' }] },
        deps
      );
      const result = await collectChatResult(stream);

      expect(execute).not.toHaveBeenCalled();
      expect(result.toolResults[0]?.output).toMatchObject({ isError: true });
    });

    it('deja pasar gtm_query_catalog con propertyAlias (anidado en filters) accesible', async () => {
      const { userId, orgId, myAlias } = await setupUserWithAccess();
      const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'filas de mi propiedad' }] });
      const deps = depsForCatalogTool('gtm_query_catalog', execute, { filters: { propertyAlias: myAlias } });

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'catálogo de mi propiedad' }] },
        deps
      );
      await collectChatResult(stream);

      expect(execute).toHaveBeenCalledWith({ filters: { propertyAlias: myAlias } }, {});
    });
  });

  /**
   * Ajuste de la auditoría: un `viewer` puede preguntarle al chat cosas de
   * solo lectura (mismo criterio que las rutas HTTP GET, viewer+), pero
   * sigue sin poder pedirle que escriba nada (editor+ para eso).
   */
  describe('viewer puede leer por el chat, pero no escribir', () => {
    async function setupViewerOnly(): Promise<{ userId: string; orgId: string; alias: string }> {
      const orgId = `org-chat-viewer-${Math.random()}`;
      const userId = `user-chat-viewer-${Math.random()}`;
      const alias = `prop-viewer-${Math.random()}`;
      await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: new Date() });
      await db.insert(user).values({ id: userId, name: 'Alguien', email: `${userId}@ejemplo.com` });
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
      await grantPropertyAccess(alias, orgId, userId, 'viewer');
      return { userId, orgId, alias };
    }

    it('deja pasar una tool de solo lectura (gtm_get_workspace_status) para un viewer', async () => {
      const { userId, orgId, alias } = await setupViewerOnly();
      const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'inSync' }] });
      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi
            .fn()
            .mockResolvedValue({ gtm_get_workspace_status: { description: 'estado del workspace', execute } }),
        }),
        streamText: fakeStreamTextCallingTools([
          { toolName: 'gtm_get_workspace_status', args: { propertyAlias: alias, workspaceId: 'ws-1' } },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        {
          userId,
          activeOrganizationId: orgId,
          messages: [{ role: 'user', content: '¿está sincronizado el workspace?' }],
        },
        deps
      );
      await collectChatResult(stream);

      expect(execute).toHaveBeenCalledWith(
        { propertyAlias: alias, workspaceId: 'ws-1', credential: { source: 'service_account' } },
        {}
      );
    });

    it('bloquea una tool que escribe (gtm_create_tag) para un viewer', async () => {
      const { userId, orgId, alias } = await setupViewerOnly();
      const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar' }] });
      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
        }),
        streamText: fakeStreamTextCallingTools([
          { toolName: 'gtm_create_tag', args: { propertyAlias: alias, workspaceId: 'ws-1', config: {} } },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'crea un tag' }] },
        deps
      );
      const result = await collectChatResult(stream);

      expect(execute).not.toHaveBeenCalled();
      expect(result.toolResults[0]?.output).toMatchObject({ isError: true });
    });
  });

  /**
   * Gap real: el modelo nunca recibía qué propiedades eligió el usuario en
   * el selector del Chat, así que no tenía ninguna señal determinística de
   * sobre cuál trabajar — ver buildSystemPrompt().
   */
  it('con activePropertyAliases elegidas, el system prompt que recibe el modelo las declara explícitamente', async () => {
    const { userId, orgId, myAlias, otherAlias } = await setupUserWithAccess();
    await grantPropertyAccess(otherAlias, orgId, userId, 'viewer');

    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({ tools: vi.fn().mockResolvedValue({}) }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        messages: [{ role: 'user', content: 'agrega un tag' }],
        activePropertyAliases: [myAlias, otherAlias],
      },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain(myAlias);
    expect(callArgs.system).toContain(otherAlias);
    expect(callArgs.system).toContain('No toques ninguna otra propiedad');
  });

  it('carga el Knowledge de la organización activa y lo pasa al system prompt', async () => {
    const { userId, orgId, myAlias } = await setupUserWithAccess();
    await createKnowledgeEvent(orgId, { name: 'purchase', description: 'compra confirmada' });

    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({ tools: vi.fn().mockResolvedValue({}) }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn(
      {
        userId,
        activeOrganizationId: orgId,
        messages: [{ role: 'user', content: 'agrega un tag' }],
        activePropertyAliases: [myAlias],
      },
      deps
    );
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toContain('Vocabulario de eventos y parámetros de esta organización');
    expect(callArgs.system).toContain('purchase: compra confirmada');
  });

  /**
   * Gate técnico del selector (la capa que realmente protege, no el
   * prompt): una propiedad accesible que el usuario NO marcó en el
   * selector se rechaza igual que una ajena.
   */
  it('rechaza una tool call sobre una propiedad accesible pero NO incluida en activePropertyAliases', async () => {
    const { userId, myAlias, otherAlias } = await setupUserWithAccess();
    const [{ organizationId }] = await db
      .select({ organizationId: gtmProperties.organizationId })
      .from(gtmProperties)
      .where(eq(gtmProperties.alias, otherAlias));
    await grantPropertyAccess(otherAlias, organizationId!, userId, 'editor');

    const execute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar' }] });
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({ gtm_create_tag: { description: 'crea un tag', execute } }),
      }),
      // otherAlias es accesible (editor) pero NO está en activePropertyAliases.
      streamText: fakeStreamTextCallingTools([
        { toolName: 'gtm_create_tag', args: { propertyAlias: otherAlias, workspaceId: 'ws-1', config: {} } },
      ]),
    } as unknown as ChatTurnDeps;

    const stream = await runChatTurn(
      { userId, messages: [{ role: 'user', content: 'toca otra propiedad' }], activePropertyAliases: [myAlias] },
      deps
    );
    const result = await collectChatResult(stream);

    expect(execute).not.toHaveBeenCalled();
    expect(result.toolResults[0]?.output).toMatchObject({ isError: true });
  });

  /**
   * Gate de ambigüedad de entidades: gtm_find_entity_by_name devuelve
   * exactMatch: null con similarMatches — ninguno de esos tagId puede
   * mutarse en el mismo turno.
   */
  describe('gate de ambigüedad de entidades', () => {
    it('bloquea gtm_update_tag sobre un tagId que salió ambiguo de gtm_find_entity_by_name en el mismo turno', async () => {
      const { userId, orgId, myAlias } = await setupUserWithAccess();
      const findExecute = vi.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              exactMatch: null,
              similarMatches: [
                { entityType: 'tag', entityId: 'tag-a', name: '[Agent] GA4 A' },
                { entityType: 'tag', entityId: 'tag-b', name: '[Agent] GA4 B' },
              ],
            }),
          },
        ],
      });
      const updateExecute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar' }] });

      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({
            gtm_find_entity_by_name: { description: 'busca', execute: findExecute },
            gtm_update_tag: { description: 'actualiza', execute: updateExecute },
          }),
        }),
        streamText: fakeStreamTextCallingTools([
          {
            toolName: 'gtm_find_entity_by_name',
            args: { propertyAlias: myAlias, workspaceId: 'ws-1', type: 'tag', nameQuery: 'GA4' },
          },
          { toolName: 'gtm_update_tag', args: { propertyAlias: myAlias, workspaceId: 'ws-1', tagId: 'tag-a', patch: {} } },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'actualiza el tag de GA4' }] },
        deps
      );
      const result = await collectChatResult(stream);

      expect(updateExecute).not.toHaveBeenCalled();
      expect(result.toolResults[1]?.output).toMatchObject({ isError: true });
    });

    it('bloquea gtm_delete_tag sobre un tagId ambiguo (mismo gate que update/pause)', async () => {
      const { userId, orgId, myAlias } = await setupUserWithAccess();
      const findExecute = vi.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              exactMatch: null,
              similarMatches: [
                { entityType: 'tag', entityId: 'tag-a', name: '[Agent] GA4 A' },
                { entityType: 'tag', entityId: 'tag-b', name: '[Agent] GA4 B' },
              ],
            }),
          },
        ],
      });
      const deleteExecute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'no debería llegar' }] });

      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({
            gtm_find_entity_by_name: { description: 'busca', execute: findExecute },
            gtm_delete_tag: { description: 'borra', execute: deleteExecute },
          }),
        }),
        streamText: fakeStreamTextCallingTools([
          {
            toolName: 'gtm_find_entity_by_name',
            args: { propertyAlias: myAlias, workspaceId: 'ws-1', type: 'tag', nameQuery: 'GA4' },
          },
          { toolName: 'gtm_delete_tag', args: { propertyAlias: myAlias, workspaceId: 'ws-1', tagId: 'tag-a' } },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'elimina el tag de GA4' }] },
        deps
      );
      const result = await collectChatResult(stream);

      expect(deleteExecute).not.toHaveBeenCalled();
      expect(result.toolResults[1]?.output).toMatchObject({ isError: true });
    });

    it('NO bloquea gtm_update_tag cuando gtm_find_entity_by_name devolvió un exactMatch (sin ambigüedad)', async () => {
      const { userId, orgId, myAlias } = await setupUserWithAccess();
      const findExecute = vi.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              exactMatch: { entityType: 'tag', entityId: 'tag-a', name: '[Agent] GA4' },
              similarMatches: [],
            }),
          },
        ],
      });
      const updateExecute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({
            gtm_find_entity_by_name: { description: 'busca', execute: findExecute },
            gtm_update_tag: { description: 'actualiza', execute: updateExecute },
          }),
        }),
        streamText: fakeStreamTextCallingTools([
          {
            toolName: 'gtm_find_entity_by_name',
            args: { propertyAlias: myAlias, workspaceId: 'ws-1', type: 'tag', nameQuery: 'GA4' },
          },
          { toolName: 'gtm_update_tag', args: { propertyAlias: myAlias, workspaceId: 'ws-1', tagId: 'tag-a', patch: {} } },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'actualiza el tag de GA4' }] },
        deps
      );
      await collectChatResult(stream);

      expect(updateExecute).toHaveBeenCalled();
    });

    it('no bloquea un tagId que nunca salió de una búsqueda ambigua', async () => {
      const { userId, orgId, myAlias } = await setupUserWithAccess();
      const updateExecute = vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      const deps: ChatTurnDeps = {
        getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openai' }),
        getSharedMcpClient: vi.fn().mockResolvedValue({
          tools: vi.fn().mockResolvedValue({ gtm_update_tag: { description: 'actualiza', execute: updateExecute } }),
        }),
        streamText: fakeStreamTextCallingTools([
          {
            toolName: 'gtm_update_tag',
            args: { propertyAlias: myAlias, workspaceId: 'ws-1', tagId: 'tag-sin-relacion', patch: {} },
          },
        ]),
      } as unknown as ChatTurnDeps;

      const stream = await runChatTurn(
        { userId, activeOrganizationId: orgId, messages: [{ role: 'user', content: 'actualiza el tag' }] },
        deps
      );
      await collectChatResult(stream);

      expect(updateExecute).toHaveBeenCalled();
    });
  });
});

describe('prompt caching de Anthropic', () => {
  it('con provider claude, el system se envía como SystemModelMessage con cacheControl ephemeral (solo este proveedor)', async () => {
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'claude' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({ tools: vi.fn().mockResolvedValue({}) }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toEqual({
      role: 'system',
      content: CHAT_SYSTEM_PROMPT,
      providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
    });
  });

  it('con provider claude, el breakpoint de tools va SOLO en la última tool del set (un breakpoint cachea todo el bloque)', async () => {
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'claude' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({
          gtm_tool_a: { description: 'a' },
          gtm_tool_b: { description: 'b' },
          gtm_tool_c: { description: 'c' },
        }),
      }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(Object.keys(callArgs.tools ?? {})).toEqual(['chat_report_process', 'gtm_tool_a', 'gtm_tool_b', 'gtm_tool_c']);
    expect((callArgs.tools!['gtm_tool_a'] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
    expect((callArgs.tools!['gtm_tool_b'] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
    expect((callArgs.tools!['gtm_tool_c'] as { providerOptions?: unknown }).providerOptions).toEqual({
      anthropic: { cacheControl: { type: 'ephemeral' } },
    });
  });

  it('con un proveedor que cachea solo (openai/deepseek/gemini), no envía ningún cacheControl — system plano y tools intactas', async () => {
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'gemini' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({
          gtm_tool_a: { description: 'a' },
          gtm_tool_b: { description: 'b' },
        }),
      }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toBe(CHAT_SYSTEM_PROMPT);
    expect((callArgs.tools!['gtm_tool_a'] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
    expect((callArgs.tools!['gtm_tool_b'] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
  });

  it('con provider openrouter, el system usa el breakpoint bajo la key "openrouter" (auditoría 2026-09-15: OpenRouter no cachea solo, necesita el mismo shape que Anthropic pero namespaced distinto)', async () => {
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openrouter' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({ tools: vi.fn().mockResolvedValue({}) }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect(callArgs.system).toEqual({
      role: 'system',
      content: CHAT_SYSTEM_PROMPT,
      providerOptions: { openrouter: { cacheControl: { type: 'ephemeral' } } },
    });
  });

  it('con provider openrouter, el breakpoint de tools va SOLO en la última tool del set', async () => {
    const deps: ChatTurnDeps = {
      getModelForUser: vi.fn().mockResolvedValue({ model: 'fake-model', provider: 'openrouter' }),
      getSharedMcpClient: vi.fn().mockResolvedValue({
        tools: vi.fn().mockResolvedValue({
          gtm_tool_a: { description: 'a' },
          gtm_tool_b: { description: 'b' },
        }),
      }),
      streamText: vi.fn().mockImplementation(() => ({ fullStream: fakeFullStream(fakeTextParts('listo')) })),
    };

    const stream = await runChatTurn({ userId: 'u1', messages: [{ role: 'user', content: 'hola' }] }, deps);
    await collectChatResult(stream);

    const [[callArgs]] = vi.mocked(deps.streamText).mock.calls;
    expect((callArgs.tools!['gtm_tool_a'] as { providerOptions?: unknown }).providerOptions).toBeUndefined();
    expect((callArgs.tools!['gtm_tool_b'] as { providerOptions?: unknown }).providerOptions).toEqual({
      openrouter: { cacheControl: { type: 'ephemeral' } },
    });
  });
});
