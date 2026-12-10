import { describe, it, expect } from 'vitest';
import { extractSelectedEventId } from '../src/ai/routes.js';

/**
 * `extractSelectedEventId` lee `metadata.selectedEventId` del último mensaje
 * `role: 'user'` — lo manda `chat-first-message-form.tsx` cuando el usuario
 * elige un evento de Knowledge en el formulario guiado (dato estructurado,
 * nunca texto a interpretar). Se testea como función pura, sin `app.inject`
 * ni DB — ver `buildSystemPrompt` (`ai/chat.ts`) para cómo se usa el
 * resultado.
 */
describe('extractSelectedEventId', () => {
  function userMessage(
    metadata?: unknown
  ): { id: string; role: 'user' | 'assistant'; metadata?: unknown; parts: Record<string, unknown>[] } {
    return { id: 'm1', role: 'user', metadata, parts: [] };
  }

  function assistantMessage(): { id: string; role: 'user' | 'assistant'; metadata?: unknown; parts: Record<string, unknown>[] } {
    return { id: 'm2', role: 'assistant', parts: [] };
  }

  it('devuelve el selectedEventId cuando está presente en el último mensaje del usuario', () => {
    expect(extractSelectedEventId([userMessage({ selectedEventId: 'ev-1' })])).toBe('ev-1');
  });

  it('devuelve undefined sin ningún mensaje de usuario', () => {
    expect(extractSelectedEventId([assistantMessage()])).toBeUndefined();
  });

  it('devuelve undefined sin metadata', () => {
    expect(extractSelectedEventId([userMessage()])).toBeUndefined();
  });

  it('devuelve undefined si metadata no trae selectedEventId', () => {
    expect(extractSelectedEventId([userMessage({ hidden: true })])).toBeUndefined();
  });

  it('devuelve undefined si selectedEventId no es un string (metadata manipulada)', () => {
    expect(extractSelectedEventId([userMessage({ selectedEventId: 123 })])).toBeUndefined();
  });

  it('usa el ÚLTIMO mensaje de usuario, nunca uno anterior de la misma conversación', () => {
    const messages = [
      userMessage({ selectedEventId: 'ev-viejo' }),
      assistantMessage(),
      userMessage({ selectedEventId: 'ev-nuevo' }),
    ];

    expect(extractSelectedEventId(messages)).toBe('ev-nuevo');
  });

  it('el mensaje del composer (sin selectedEventId) no arrastra el de un turno anterior', () => {
    const messages = [userMessage({ selectedEventId: 'ev-1' }), assistantMessage(), userMessage()];

    expect(extractSelectedEventId(messages)).toBeUndefined();
  });
});
