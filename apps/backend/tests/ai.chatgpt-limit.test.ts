/**
 * Cómo llegan al chat los límites del plan de ChatGPT. Se simula la respuesta de
 * OpenAI y se usa el SDK real, porque el aviso depende de lo que este entregue.
 */
import { streamText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getModel } from '../src/ai/adapter.js';
import { chatGptErrorMessage } from '../src/ai/chatgpt-errors.js';

afterEach(() => vi.unstubAllGlobals());

const event = (data: Record<string, unknown>) => `event: ${String(data.type)}\ndata: ${JSON.stringify(data)}\n\n`;

function openAiReplies(response: () => Response) {
  vi.stubGlobal('fetch', async () => response());
}

const failedMidStream = (code: string) => () =>
  new Response(
    event({ type: 'response.created', sequence_number: 0, response: { id: 'r1', created_at: 0, model: 'm', service_tier: null } }) +
      event({
        type: 'response.failed',
        sequence_number: 1,
        response: { id: 'r1', error: { code, message: 'limit' }, incomplete_details: null, usage: null, service_tier: null },
      }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );

const rejected = (code: string, status: number) => () =>
  new Response(JSON.stringify({ error: { code, message: 'limit', type: 'invalid_request_error', param: null } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

async function firstError(): Promise<unknown> {
  let captured: unknown;
  const result = streamText({
    model: getModel({ provider: 'chatgpt', selectedModel: 'modelo-a', apiKey: 'token' }),
    prompt: 'hola',
    maxRetries: 0,
    onError: () => {},
  });
  for await (const part of result.fullStream) {
    if (part.type === 'error') captured ??= part.error;
  }
  return captured;
}

describe('límites del plan de ChatGPT', () => {
  it.each([
    ['subscription_sharing_usage_limit_exceeded', /se comparte entre todas las aplicaciones/],
    ['subscription_sharing_usage_unavailable', /no permite usar tu plan/],
  ])('explica %s cuando llega a mitad de la respuesta', async (code, expected) => {
    openAiReplies(failedMidStream(code));
    expect(chatGptErrorMessage(await firstError())).toMatch(expected);
  });

  it('lo explica también cuando OpenAI rechaza la solicitud de entrada', async () => {
    openAiReplies(rejected('subscription_sharing_usage_limit_exceeded', 429));
    expect(chatGptErrorMessage(await firstError())).toMatch(/cinco horas/);
  });

  it('no confunde otros errores con un límite del plan', async () => {
    openAiReplies(rejected('server_error', 500));
    expect(chatGptErrorMessage(await firstError())).toBeNull();
    expect(chatGptErrorMessage(new Error('sin red'))).toBeNull();
    expect(chatGptErrorMessage(undefined)).toBeNull();
  });
});
