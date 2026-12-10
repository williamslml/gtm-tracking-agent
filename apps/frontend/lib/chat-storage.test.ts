import { beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_RETENTION_TTL_MS,
  clearStoredChatState,
  loadStoredChatState,
  saveStoredChatState,
} from './chat-storage';

const KEY = 'test-chat-history';

beforeEach(() => {
  localStorage.clear();
});

describe('chat-storage', () => {
  it('guarda y recupera los mensajes junto con los pickIds ya manejados', () => {
    saveStoredChatState(KEY, [{ id: 'm1', role: 'user' }, { id: 'm2', role: 'assistant' }], ['pick-1']);

    const state = loadStoredChatState(KEY);
    expect(state?.messages).toEqual([{ id: 'm1', role: 'user' }, { id: 'm2', role: 'assistant' }]);
    expect(state?.handledPickIds).toEqual(['pick-1']);
  });

  it('borra la entrada y devuelve null cuando pasó el plazo máximo de 30 días', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        messages: [{ id: 'm1', role: 'user' }],
        handledPickIds: [],
        savedAt: Date.now() - CHAT_RETENTION_TTL_MS - 1000,
      })
    );

    expect(loadStoredChatState(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('devuelve null ante un JSON corrupto sin romper', () => {
    localStorage.setItem(KEY, '{esto-no-es-json');

    expect(loadStoredChatState(KEY)).toBeNull();
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it('borra la entrada guardada', () => {
    saveStoredChatState(KEY, [{ id: 'm1', role: 'user' }]);

    clearStoredChatState(KEY);
    expect(loadStoredChatState(KEY)).toBeNull();
  });
});