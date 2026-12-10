/** El sandbox muestra una tarjeta de proceso de ejemplo con el mismo formato que el chat real. */
import { readUIMessageStream } from 'ai';
import { describe, expect, it } from 'vitest';
import { demoResponseToStream, type ChatUIMessage } from './chat-transport';
import { resolveDemoRequest } from './demo-data';
import { buildProcessCard } from './process-card';

describe('respuesta de chat del sandbox', () => {
  it('arma un mensaje con su tarjeta de proceso', async () => {
    const response = await resolveDemoRequest('POST', '/users/u1/chat', JSON.stringify({ messages: [] }));
    const errors: unknown[] = [];
    let message: ChatUIMessage | undefined;
    for await (const snapshot of readUIMessageStream<ChatUIMessage>({ stream: demoResponseToStream(response), onError: (error) => errors.push(error) })) {
      message = snapshot;
    }
    expect(errors).toEqual([]);
    const card = buildProcessCard(message!.parts, { stepTimes: message!.metadata?.stepTimes });
    expect(card).toMatchObject({ status: 'in_review', title: 'Medición del botón de compra' });
    expect(card!.steps).toHaveLength(3);
    expect(card!.question?.options).toHaveLength(2);
  });
});
