/**
 * Sincronización del historial en escritorio (lib/chat-sync.ts): combinación
 * por versión y el recorrido con un proceso principal simulado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatUIMessage } from './chat-transport';
import {
  deleteConversation,
  getConversationState,
  renameConversation,
  resetConversationStoreForTests,
  saveActiveTurn,
  setConversationOwner,
  type StoredConversation,
} from './chat-conversations';
import { mergeRemoteChanges, resetChatSyncForTests, startChatSync, syncChatHistory } from './chat-sync';
import type { DesktopChatsApi } from './desktop-api';

function conversation(id: string, updatedAt: number, extra: Partial<StoredConversation> = {}): StoredConversation {
  return { id, title: id, messages: [], handledPickIds: [], createdAt: updatedAt, updatedAt, ...extra };
}

describe('mergeRemoteChanges', () => {
  it('gana la copia más nueva, contando renombrar', () => {
    const local = [conversation('a', 100), conversation('b', 100, { changedAt: 300 })];
    const merged = mergeRemoteChanges(local, {
      conversations: [conversation('a', 200, { title: 'remota' }), conversation('b', 200, { title: 'vieja' }), conversation('c', 50)],
      deleted: [],
    }, {});
    expect(merged.find((item) => item.id === 'a')?.title).toBe('remota');
    expect(merged.find((item) => item.id === 'b')?.title).toBe('b');
    expect(merged.map((item) => item.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('aplica eliminaciones iguales o más nuevas y respeta las pendientes', () => {
    const local = [conversation('a', 100), conversation('b', 500)];
    const merged = mergeRemoteChanges(local, {
      conversations: [conversation('c', 100), conversation('d', 900)],
      deleted: [{ id: 'a', updatedAt: 100 }, { id: 'b', updatedAt: 400 }],
    }, { c: { op: 'delete', at: 200 }, d: { op: 'delete', at: 200 } });
    expect(merged.map((item) => item.id).sort()).toEqual(['b', 'd']);
  });

  it('ignora lo que no tiene forma de conversación', () => {
    expect(mergeRemoteChanges([], { conversations: [{ id: 'x' }, null], deleted: [] }, {})).toEqual([]);
  });
});

function userMessage(text: string): ChatUIMessage {
  return { id: text, role: 'user', parts: [{ type: 'text', text }] } as unknown as ChatUIMessage;
}

describe('sincronización en escritorio', () => {
  let api: { [K in keyof DesktopChatsApi]: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    localStorage.clear();
    resetChatSyncForTests();
    resetConversationStoreForTests();
    api = {
      status: vi.fn(),
      pull: vi.fn(async () => ({ ok: true, syncId: 's1', next: '7', restarted: false, conversations: [], deleted: [], unreadable: 0, notice: null })),
      push: vi.fn(async () => ({ ok: true, applied: true })),
      remove: vi.fn(async () => ({ ok: true, applied: true })),
    };
    (window as unknown as { desktopBridge: unknown }).desktopBridge = { isDesktop: true, chats: api };
  });

  afterEach(() => {
    resetChatSyncForTests();
    delete (window as unknown as { desktopBridge?: unknown }).desktopBridge;
    setConversationOwner(null);
  });

  it('sube los cambios locales y trae los remotos', async () => {
    setConversationOwner('cuenta-a');
    startChatSync();
    await syncChatHistory();
    saveActiveTurn({ messages: [userMessage('hola')], handledPickIds: [], conversationId: null });
    const id = getConversationState().conversations[0]!.id;
    renameConversation(id, 'Saludo');
    api.pull.mockResolvedValueOnce({
      ok: true, syncId: 's1', next: '9', restarted: false, unreadable: 0, notice: null, deleted: [],
      conversations: [conversation('de-otro-equipo', Date.now())],
    });
    await syncChatHistory();
    expect(api.push).toHaveBeenCalledWith(expect.objectContaining({ id, title: 'Saludo' }));
    expect(getConversationState().conversations.map((item) => item.id)).toContain('de-otro-equipo');
    expect(JSON.parse(localStorage.getItem('chat-sync:cuenta-a')!)).toMatchObject({ since: '9', syncId: 's1', pending: {} });

    deleteConversation('de-otro-equipo');
    await syncChatHistory({ pull: false });
    expect(api.remove).toHaveBeenCalledWith({ id: 'de-otro-equipo', deletedAt: expect.any(Number) });
  });

  it('con otra clave o espacio vuelve a subir todo lo de este equipo', async () => {
    setConversationOwner('cuenta-b');
    saveActiveTurn({ messages: [userMessage('previa')], handledPickIds: [], conversationId: null });
    api.pull.mockResolvedValueOnce({ ok: true, syncId: 's2', next: '0', restarted: true, conversations: [], deleted: [], unreadable: 0, notice: 'history_reset' });
    startChatSync();
    await syncChatHistory();
    expect(api.push).toHaveBeenCalledTimes(1);
  });

  it('si falla deja lo pendiente para el próximo intento', async () => {
    setConversationOwner('cuenta-c');
    startChatSync();
    await syncChatHistory();
    api.push.mockResolvedValueOnce({ ok: false, error: 'unavailable' });
    saveActiveTurn({ messages: [userMessage('sin red')], handledPickIds: [], conversationId: null });
    await syncChatHistory({ pull: false });
    expect(Object.keys(JSON.parse(localStorage.getItem('chat-sync:cuenta-c')!).pending)).toHaveLength(1);
    await syncChatHistory({ pull: false });
    expect(JSON.parse(localStorage.getItem('chat-sync:cuenta-c')!).pending).toEqual({});
  });

  it('no hace nada en la web', async () => {
    delete (window as unknown as { desktopBridge?: unknown }).desktopBridge;
    setConversationOwner('cuenta-d');
    startChatSync();
    saveActiveTurn({ messages: [userMessage('web')], handledPickIds: [], conversationId: null });
    await syncChatHistory();
    expect(api.pull).not.toHaveBeenCalled();
    expect(localStorage.getItem('chat-sync:cuenta-d')).toBeNull();
  });
});
