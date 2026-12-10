import type { ChatUIMessage } from './chat-transport';

/** Texto visible de un mensaje: une sus partes de texto, sin tool calls. */
export function messageText(message: ChatUIMessage): string {
  return message.parts
    .filter((part): part is Extract<ChatUIMessage['parts'][number], { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('');
}
