/**
 * Store multi-conversación del chat ("Recientes", ver lib/chat-conversations.ts).
 * El store es un singleton de módulo que se lee del localStorage recién al
 * importar — el `beforeEach` limpia el storage y reinicia ese estado en
 * memoria (resetConversationStoreForTests), para que cada test arranque como
 * un borrador nuevo.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatUIMessage } from './chat-transport';
import {
  CHAT_CONVERSATIONS_KEY,
  DEMO_CHAT_CONVERSATIONS_KEY,
  DEFAULT_CONVERSATION_TITLE,
  resetConversationStoreForTests,
  startNewConversation,
  saveActiveTurn,
  openConversation,
  deleteConversation,
  renameConversation,
  getConversationState,
  getConversationSwitchNonce,
  setConversationOwner,
  firstVisibleUserText,
  type StoredConversation,
} from './chat-conversations';
import { setDemoMode } from './demo-mode';
import { GENERAL_CHAT_KEY } from './chat-storage';

function message(role: 'user' | 'assistant', text: string, hidden = false): ChatUIMessage {
  return {
    id: `${role}-${text}`,
    role,
    parts: [{ type: 'text', text }],
    ...(hidden ? { metadata: { hidden: true } } : {}),
  } as unknown as ChatUIMessage;
}

function stored(id: number, options?: Partial<StoredConversation>): StoredConversation {
  return {
    id: `conv-${id}`,
    title: `Conversación ${id}`,
    messages: [],
    handledPickIds: [],
    createdAt: Date.now() - 1000 + id,
    updatedAt: Date.now() - 1000 + id,
    ...options,
  };
}

beforeEach(() => {
  localStorage.clear();
  setDemoMode(false);
  resetConversationStoreForTests();
});

describe('firstVisibleUserText', () => {
  it('usa el primer mensaje de user visible, ignorando ocultos', () => {
    expect(
      firstVisibleUserText([message('user', 'continuación oculta', true), message('user', 'trackea el CTA')])
    ).toBe('trackea el CTA');
  });

  it('ignora mensajes de assistant', () => {
    expect(firstVisibleUserText([message('assistant', 'Listo'), message('user', ' el primer texto ')]).trim()).toBe(
      'el primer texto'
    );
  });

  it('devuelve string vacío sin mensaje de usuario visible', () => {
    expect(firstVisibleUserText([message('assistant', 'Listo')])).toBe('');
  });
});

describe('ciclo de vida de las conversaciones', () => {
  it('un borrador sin mensajes no persiste nada: "Nueva conversación" no crea una conversación', () => {
    startNewConversation();
    expect(getConversationState().conversations).toHaveLength(0);
    expect(localStorage.getItem(CHAT_CONVERSATIONS_KEY)).toBeNull();
  });

  it('el primer turno crea la conversación con el primer mensaje visible como título y la persiste', () => {
    saveActiveTurn({
      messages: [message('user', 'agrega un tag de GA4'), message('assistant', 'Listo.')],
      handledPickIds: ['pick-1'],
    });

    const state = getConversationState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]!.title).toBe('agrega un tag de GA4');
    expect(state.conversations[0]!.messages).toHaveLength(2);
    expect(state.conversations[0]!.handledPickIds).toEqual(['pick-1']);
    expect(state.activeConversationId).toBe(state.conversations[0]!.id);

    const persisted = JSON.parse(localStorage.getItem(CHAT_CONVERSATIONS_KEY)!) as { conversations: StoredConversation[] };
    expect(persisted.conversations).toHaveLength(1);
    expect(persisted.conversations[0]!.title).toBe('agrega un tag de GA4');
  });

  it('los turnos siguientes actualizan la MISMA conversación, sin duplicarla', () => {
    saveActiveTurn({ messages: [message('user', 'hola'), message('assistant', 'primera')], handledPickIds: [] });
    const firstId = getConversationState().conversations[0]!.id;
    saveActiveTurn({ messages: [message('user', 'hola'), message('assistant', 'primera')], handledPickIds: ['p'] });

    const state = getConversationState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]!.id).toBe(firstId);
    expect(state.conversations[0]!.handledPickIds).toEqual(['p']);
  });

  it('"Nueva conversación" vuelve al borrador y deja la anterior guardada; el borrador recién una pasa a ser otra conversación', () => {
    saveActiveTurn({ messages: [message('user', 'una'), message('assistant', 'ok')], handledPickIds: [] });
    startNewConversation();
    expect(getConversationState().activeConversationId).toBeNull();
    expect(getConversationState().conversations).toHaveLength(1);

    saveActiveTurn({ messages: [message('user', 'otra'), message('assistant', 'listo')], handledPickIds: [] });
    const state = getConversationState();
    expect(state.conversations).toHaveLength(2);
    expect(state.activeConversationId).not.toBeNull();
  });

  it('openConversation conmuta la conversación activa', () => {
    saveActiveTurn({ messages: [message('user', 'a'), message('assistant', 'ok')], handledPickIds: [] });
    const firstId = getConversationState().conversations[0]!.id;
    startNewConversation();
    saveActiveTurn({ messages: [message('user', 'b'), message('assistant', 'ok')], handledPickIds: [] });
    const secondId = getConversationState().conversations[1]!.id;

    openConversation(firstId);
    expect(getConversationState().activeConversationId).toBe(firstId);
    openConversation(secondId);
    expect(getConversationState().activeConversationId).toBe(secondId);
  });

  it('deleteConversation borra la fila y, si era la activa, deja un borrador nuevo', () => {
    saveActiveTurn({ messages: [message('user', 'única'), message('assistant', 'ok')], handledPickIds: [] });
    const id = getConversationState().conversations[0]!.id;

    deleteConversation(id);
    const state = getConversationState();
    expect(state.conversations).toHaveLength(0);
    expect(state.activeConversationId).toBeNull();
  });

  it('deleteConversation mantiene la activa si borra otra', () => {
    saveActiveTurn({ messages: [message('user', 'a'), message('assistant', 'ok')], handledPickIds: [] });
    const firstId = getConversationState().conversations[0]!.id;
    startNewConversation();
    saveActiveTurn({ messages: [message('user', 'b'), message('assistant', 'ok')], handledPickIds: [] });

    deleteConversation(firstId);
    expect(getConversationState().conversations).toHaveLength(1);
    expect(getConversationState().activeConversationId).toBe(getConversationState().conversations[0]!.id);
  });

  it('renameConversation cambia el título (recortado) y no pisa el de las demás', () => {
    saveActiveTurn({ messages: [message('user', 'a'), message('assistant', 'ok')], handledPickIds: [] });
    const id = getConversationState().conversations[0]!.id;
    renameConversation(id, '  Mi título nuevo  ');
    expect(getConversationState().conversations[0]!.title).toBe('Mi título nuevo');

    renameConversation(id, '   ');
    expect(getConversationState().conversations[0]!.title).toBe('Mi título nuevo');
  });

  it('el título por defecto queda fijo al crearse (un rename posterior no se pisa con el primer mensaje)', () => {
    saveActiveTurn({ messages: [message('user', 'primera'), message('assistant', 'ok')], handledPickIds: [] });
    const id = getConversationState().conversations[0]!.id;
    renameConversation(id, 'Renombrada');
    saveActiveTurn({ messages: [message('user', 'primera'), message('assistant', 'ok')], handledPickIds: [] });
    expect(getConversationState().conversations[0]!.title).toBe('Renombrada');
  });
});

describe('persistencia entre "reloads" y vencimiento', () => {
  it('una conversación guardada sobrevive a una recarga (se vuelve a leer del storage)', () => {
    saveActiveTurn({ messages: [message('user', 'persistida'), message('assistant', 'ok')], handledPickIds: ['pfile'] });
    resetConversationStoreForTests();

    const state = getConversationState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]!.title).toBe('persistida');
    expect(state.conversations[0]!.handledPickIds).toEqual(['pfile']);
    expect(state.activeConversationId).toBe(state.conversations[0]!.id);
  });

  it('una conversación con >30 días desde su último turno se descarta al cargar', () => {
    const expired = stored(1, { updatedAt: Date.now() - 31 * 24 * 60 * 60 * 1000 });
    const fresh = stored(2, { updatedAt: Date.now() - 1000 });
    localStorage.setItem(CHAT_CONVERSATIONS_KEY, JSON.stringify({ conversations: [expired, fresh], activeConversationId: expired.id }));
    resetConversationStoreForTests();

    const state = getConversationState();
    expect(state.conversations.map((c) => c.id)).toEqual([fresh.id]);
    expect(state.activeConversationId).toBeNull();
  });

  it('JSON corrupto se trata como vacío', () => {
    localStorage.setItem(CHAT_CONVERSATIONS_KEY, '{no soy json');
    resetConversationStoreForTests();
    expect(getConversationState().conversations).toHaveLength(0);
  });

  it('registros malformados dentro de conversations se descartan', () => {
    localStorage.setItem(
      CHAT_CONVERSATIONS_KEY,
      JSON.stringify({ conversations: [{ id: 'rota' }, stored(1)], activeConversationId: 'rota' })
    );
    resetConversationStoreForTests();
    const state = getConversationState();
    expect(state.conversations.map((c) => c.id)).toEqual(['conv-1']);
    expect(state.activeConversationId).toBeNull();
  });
});

describe('migración del formato viejo (una sola conversación)', () => {
  it('convierte el historial viejo bajo GENERAL_CHAT_KEY a la primera conversación y borra la clave vieja', () => {
    localStorage.setItem(
      GENERAL_CHAT_KEY,
      JSON.stringify({ messages: [message('user', 'vieja conversación'), message('assistant', 'ok')], handledPickIds: ['p'], savedAt: Date.now() })
    );
    resetConversationStoreForTests();

    const state = getConversationState();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]!.title).toBe('vieja conversación');
    expect(state.conversations[0]!.handledPickIds).toEqual(['p']);
    expect(state.activeConversationId).toBe(state.conversations[0]!.id);
    expect(localStorage.getItem(GENERAL_CHAT_KEY)).toBeNull();
  });

  it('no pisa conversaciones del formato nuevo si ya existen', () => {
    saveActiveTurn({ messages: [message('user', 'nueva'), message('assistant', 'ok')], handledPickIds: [] });
    const newIds = getConversationState().conversations.map((c) => c.id);
    localStorage.setItem(GENERAL_CHAT_KEY, JSON.stringify({ messages: [message('user', 'vieja')], savedAt: Date.now() }));
    resetConversationStoreForTests();

    const state = getConversationState();
    expect(state.conversations.map((c) => c.id)).toEqual(newIds);
    expect(localStorage.getItem(GENERAL_CHAT_KEY)).toBeNull();
  });

  it('un historial viejo sin mensajes de usuario visible usa el título por defecto', () => {
    localStorage.setItem(
      GENERAL_CHAT_KEY,
      JSON.stringify({ messages: [message('assistant', 'Listo')], handledPickIds: [], savedAt: Date.now() })
    );
    resetConversationStoreForTests();
    expect(getConversationState().conversations[0]!.title).toBe(DEFAULT_CONVERSATION_TITLE);
  });
});

describe('chats de ejemplo del sandbox (solo con modo demo activo)', () => {
  const DEMO_TITLES = [
    '¿Cómo mido las compras en GA4?',
    'Agrega un tag para cuando alguien hace clic en el botón de cotizar',
    'La vista previa no muestra mis tags',
  ];

  it('activar el sandbox siembra chats ficticios en Recientes, activa el primero y los guarda bajo la clave demo', () => {
    setDemoMode(true);

    const state = getConversationState();
    expect(state.conversations).toHaveLength(3);
    expect(state.conversations.map((c) => c.title)).toEqual(DEMO_TITLES);
    expect(state.activeConversationId).toBe(state.conversations[0]!.id);
    expect(state.conversations[0]!.messages).toHaveLength(2);
    expect(state.conversations[0]!.handledPickIds).toEqual([]);

    const persisted = JSON.parse(localStorage.getItem(DEMO_CHAT_CONVERSATIONS_KEY)!) as {
      conversations: StoredConversation[];
    };
    expect(persisted.conversations).toHaveLength(3);
    expect(localStorage.getItem(CHAT_CONVERSATIONS_KEY)).toBeNull();
  });

  it('las conversaciones reales no se tocan al entrar al sandbox y se restauran al salir', () => {
    saveActiveTurn({ messages: [message('user', 'mi conversación real'), message('assistant', 'ok')], handledPickIds: ['p'] });

    setDemoMode(true);
    expect(getConversationState().conversations.map((c) => c.title)).toEqual(DEMO_TITLES);
    const real = JSON.parse(localStorage.getItem(CHAT_CONVERSATIONS_KEY)!) as { conversations: StoredConversation[] };
    expect(real.conversations.map((c) => c.title)).toEqual(['mi conversación real']);

    setDemoMode(false);
    const state = getConversationState();
    expect(state.conversations.map((c) => c.title)).toEqual(['mi conversación real']);
    expect(state.conversations[0]!.handledPickIds).toEqual(['p']);
  });

  it('reactivar el sandbox resetea y re-siembra los chats de ejemplo', () => {
    setDemoMode(true);
    deleteConversation(getConversationState().conversations[0]!.id);
    expect(getConversationState().conversations).toHaveLength(2);

    setDemoMode(false);
    setDemoMode(true);
    const state = getConversationState();
    expect(state.conversations).toHaveLength(3);
    expect(state.conversations.map((c) => c.title)).toEqual(DEMO_TITLES);
  });

  it('con el sandbox ya activo, una recarga no pisa los chats sembrados', () => {
    setDemoMode(true);
    resetConversationStoreForTests();

    const state = getConversationState();
    expect(state.conversations).toHaveLength(3);
    expect(state.conversations.map((c) => c.title)).toEqual(DEMO_TITLES);
    expect(state.activeConversationId).toBe(state.conversations[0]!.id);
  });

  it('la migración del formato viejo no aplica dentro del sandbox', () => {
    localStorage.setItem(
      GENERAL_CHAT_KEY,
      JSON.stringify({ messages: [message('user', 'historial viejo'), message('assistant', 'ok')], savedAt: Date.now() })
    );
    setDemoMode(true);

    expect(getConversationState().conversations.map((c) => c.title)).toEqual(DEMO_TITLES);
    expect(localStorage.getItem(GENERAL_CHAT_KEY)).not.toBeNull();
  });
});

describe('cambio de cuenta', () => {
  it('al cambiar de dueño se carga SU historial y cuenta como cambio de conversación, para que el chat no siga mostrando el de la cuenta anterior', () => {
    setConversationOwner('cuenta-a');
    saveActiveTurn({ messages: [message('user', 'pedido de A'), message('assistant', 'ok')], handledPickIds: [] });
    const nonceBefore = getConversationSwitchNonce();

    setConversationOwner('cuenta-b');

    expect(getConversationSwitchNonce()).toBeGreaterThan(nonceBefore);
    expect(getConversationState().conversations).toHaveLength(0);
    expect(getConversationState().activeConversationId).toBeNull();
    setConversationOwner(null);
  });
});
