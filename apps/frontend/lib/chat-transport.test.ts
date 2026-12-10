import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UIMessageChunk } from 'ai';
import {
  CHAT_HISTORY_WINDOW,
  createChatTransport,
  demoResponseToStream,
  trimChatHistory,
  type ChatUIMessage,
} from './chat-transport';

async function collectChunks(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
  const reader = stream.getReader();
  const chunks: UIMessageChunk[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return chunks;
}

describe('trimChatHistory', () => {
  it('mantiene intacto un historial dentro de la ventana', () => {
    const messages = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}` }));
    expect(trimChatHistory(messages)).toHaveLength(10);
  });

  it('recorta a la ventana quedándose con las últimas, en orden', () => {
    const messages = Array.from({ length: 45 }, (_, i) => ({ id: `m${i}` }));
    const trimmed = trimChatHistory(messages);
    expect(trimmed).toHaveLength(CHAT_HISTORY_WINDOW);
    expect(trimmed[0]?.id).toBe('m5');
    expect(trimmed[trimmed.length - 1]?.id).toBe('m44');
  });
});

describe('createChatTransport', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('reenvía solo las últimas mensajes de la ventana, no el historial completo', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, body: new ReadableStream({ start(controller) { controller.close(); } }) } as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);

    const transport = createChatTransport(() => 'u1', () => ['sitio-web']);
    const messages = Array.from({ length: 45 }, (_, i) => ({ id: `m${i}`, role: 'user' })) as unknown as ChatUIMessage[];
    await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'test-chat',
      messageId: undefined,
      messages,
      abortSignal: new AbortController().signal,
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/backend/users/u1/chat');
    const body = JSON.parse(init?.body as string) as { messages: { id: string }[]; activePropertyAliases: string[] };
    expect(body.messages).toHaveLength(CHAT_HISTORY_WINDOW);
    expect(body.messages[0]?.id).toBe('m5');
    expect(body.messages[body.messages.length - 1]?.id).toBe('m44');
    expect(body.activePropertyAliases).toEqual(['sitio-web']);
  });
});

/** Codifica una lista de UIMessageChunk como el stream SSE real que manda el backend (`data: {...}\n\n`, cerrando con `[DONE]`), como bytes crudos — igual que `response.body` de un `fetch` real. */
function sseStreamFromChunks(chunks: unknown[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
}

describe('createChatTransport — decodifica el stream SSE real, nunca lo devuelve crudo', () => {
  it('bug real encontrado y confirmado (2026-09-16, reportado por el usuario): `response.body` de un fetch real es bytes crudos (ReadableStream<Uint8Array>) — devolverlo tal cual (con un cast mentiroso) hacía que useChat leyera `chunk.type` de un Uint8Array (siempre undefined) y reventara con "Cannot read properties of undefined (reading \'startsWith\')" en TODO mensaje real, sin importar el contenido. El modo demo y los demás tests de este archivo nunca lo detectaban porque arman UIMessageChunk ya parseados a mano, nunca bytes SSE crudos.', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      body: sseStreamFromChunks([
        { type: 'start' },
        { type: 'text-start', id: 't1' },
        { type: 'text-delta', id: 't1', delta: 'Hola' },
        { type: 'text-end', id: 't1' },
        { type: 'finish', finishReason: 'stop' },
      ]),
    } as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);

    const transport = createChatTransport(() => 'u1', () => []);
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 'test-chat',
      messageId: undefined,
      messages: [],
      abortSignal: new AbortController().signal,
    });
    const chunks = await collectChunks(stream);

    // Si sendMessages devolviera los bytes crudos sin decodificar, cada
    // "chunk" leído sería un Uint8Array (o algo sin "type" real), no un
    // UIMessageChunk — este assert es justo lo que fallaba antes del fix.
    expect(chunks.map((c) => c.type)).toEqual(['start', 'text-start', 'text-delta', 'text-end', 'finish']);
    const textDelta = chunks.find((c): c is Extract<UIMessageChunk, { type: 'text-delta' }> => c.type === 'text-delta');
    expect(textDelta?.delta).toBe('Hola');
  });
});

describe('demoResponseToStream', () => {
  it('manda la hora de envío en el chunk "start" — mismo criterio que el backend real (messageMetadata), para que el sandbox también muestre la hora bajo la burbuja', async () => {
    const before = Date.now();
    const chunks = await collectChunks(demoResponseToStream({ text: 'listo' }));
    const after = Date.now();

    const startChunk = chunks.find((c): c is Extract<UIMessageChunk, { type: 'start' }> => c.type === 'start');
    const sentAt = (startChunk?.messageMetadata as { sentAt?: number } | undefined)?.sentAt;
    expect(sentAt).toBeGreaterThanOrEqual(before);
    expect(sentAt).toBeLessThanOrEqual(after);
  });
});