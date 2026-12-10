/**
 * Store de conversaciones del chat general (sidebar "Recientes" + panel), la
 * evolución del modelo de una sola conversación persistida (ver
 * `chat-storage.ts`, que sigue para el widget de Monitoreo) a múltiples
 * conversaciones con nombre, delete con `el menu de 3 puntitos` y rename,
 * tal como el sidebar de ChatGPT/Gemini (pedido explícito del usuario,
 * 2026-09-15).
 *
 * Reglas de vida (heredadas del modelo anterior, ARCHITECTURE.md 15):
 * - Cada conversación se conserva como máximo `CHAT_RETENTION_TTL_MS` (30
 *   días) desde su último turno; al cargar, las vencidas se borran solas.
 * - Un borrador (sin mensajes) NO es una conversación: "Nueva conversación"
 *   solo materializa una fila en Recientes cuando hay al menos 1 mensaje.
 * - El backend no guarda conversaciones (DATABASE.md no tiene tabla); todo
 *   vive en localStorage bajo `CHAT_CONVERSATIONS_KEY`. En escritorio además se
 *   sincroniza cifrado de punta a punta entre los equipos de la persona
 *   (`chat-sync.ts`); en la web no.
 * - Con el sandbox activo todo se guarda bajo `DEMO_CHAT_CONVERSATIONS_KEY`
 *   y se siembran chats de ejemplo en Recientes (pedido explícito del
 *   usuario, 2026-09-15) — el historial real, bajo la clave normal, no se
 *   toca ni se lee mientras el sandbox está encendido.
 *
 * Store mínimo fuera de React (`useSyncExternalStore`) para que el sidebar
 * (que se renderiza en todas las pantallas vía app-shell) y el chat-panel
 * (en `/`) compartan el mismo estado sin prop drilling.
 */
import { useSyncExternalStore } from 'react';
import type { ChatUIMessage } from './chat-transport';
import { messageText } from './chat-message-text';
import { CHAT_RETENTION_TTL_MS, GENERAL_CHAT_KEY } from './chat-storage';
import { isDemoModeEnabled, subscribeDemoMode } from './demo-mode';

export const CHAT_CONVERSATIONS_KEY = 'chat-conversations';

/**
 * Usuario dueño del historial cargado en memoria. La clave de storage se scopea
 * por usuario para que un navegador compartido (o un logout/login de otra
 * cuenta) no muestre el historial del anterior (auditoría 2026-09-19).
 */
let conversationOwner: string | null = null;
export const DEMO_CHAT_CONVERSATIONS_KEY = 'chat-conversations-demo';
export const DEFAULT_CONVERSATION_TITLE = 'Nueva conversación';

/** El sandbox aísla los chats de ejemplo bajo su propia clave para nunca pisar ni leer el historial real (ver demo-mode.ts). */
function conversationsStorageKey(): string {
  if (isDemoModeEnabled()) return DEMO_CHAT_CONVERSATIONS_KEY;
  return conversationOwner ? `${CHAT_CONVERSATIONS_KEY}:${conversationOwner}` : CHAT_CONVERSATIONS_KEY;
}

export interface StoredConversation {
  id: string;
  title: string;
  messages: ChatUIMessage[];
  handledPickIds: string[];
  createdAt: number;
  updatedAt: number;
  /** Cuándo se reabrió para corregir algo ya publicado. */
  reopenedAt?: number;
  /**
   * Último cambio que no es un turno (renombrar, reabrir). Junto con `updatedAt`
   * decide qué copia gana al sincronizar entre equipos, sin alterar el orden de
   * Recientes ni el vencimiento de 30 días, que siguen usando `updatedAt`.
   */
  changedAt?: number;
}

/**
 * Aviso de cambios locales para la sincronización privada del escritorio
 * (`chat-sync.ts`). Nunca se emite dentro del sandbox: los chats de ejemplo no se sincronizan.
 */
export type ConversationSyncEvent = { type: 'changed'; id: string } | { type: 'deleted'; id: string; at: number };
let syncListener: ((event: ConversationSyncEvent) => void) | null = null;

export function setConversationSyncListener(listener: ((event: ConversationSyncEvent) => void) | null): void {
  syncListener = listener;
}

function notifySync(event: ConversationSyncEvent): void {
  if (!syncListener || isDemoModeEnabled()) return;
  try {
    syncListener(event);
  } catch {
    // La sincronización nunca debe impedir guardar en este equipo.
  }
}

/** Versión de una conversación para resolver cuál gana entre equipos. */
export function conversationVersion(conversation: Pick<StoredConversation, 'updatedAt' | 'changedAt'>): number {
  return Math.max(conversation.updatedAt, conversation.changedAt ?? 0);
}

export interface ConversationState {
  conversations: StoredConversation[];
  /** `null` = borrador nuevo sin mensajes (todavía no es una conversación real). */
  activeConversationId: string | null;
}

function makeConversationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Primer mensaje de `user` visible (nunca la continuación oculta de un pick) como título por defecto. */
export function firstVisibleUserText(messages: readonly ChatUIMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    if (message.metadata?.hidden) continue;
    const text = messageText(message).trim();
    if (text) return text;
  }
  return '';
}

export function isConversation(value: unknown): value is StoredConversation {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || typeof v.title !== 'string') return false;
  if (!Array.isArray(v.messages)) return false;
  if (!Array.isArray(v.handledPickIds)) return false;
  if (typeof v.createdAt !== 'number' || typeof v.updatedAt !== 'number') return false;
  return true;
}

function dropIfExpired(state: ConversationState): ConversationState {
  const now = Date.now();
  const conversations = state.conversations.filter((conversation) => now - conversation.updatedAt <= CHAT_RETENTION_TTL_MS);
  const activeConversationId =
    conversations.some((conversation) => conversation.id === state.activeConversationId)
      ? state.activeConversationId
      : null;
  return { conversations, activeConversationId };
}

/** Migración del formato viejo (una sola conversación bajo `GENERAL_CHAT_KEY`): nace como la primera conversación si no hay ninguna. */
function migrateLegacySingleChat(): ConversationState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(GENERAL_CHAT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    localStorage.removeItem(GENERAL_CHAT_KEY);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const p = parsed as Record<string, unknown>;
    if (!Array.isArray(p.messages)) return null;
    const messages = p.messages as ChatUIMessage[];
    const now = Date.now();
    const conversation: StoredConversation = {
      id: makeConversationId(),
      title: firstVisibleUserText(messages) || DEFAULT_CONVERSATION_TITLE,
      messages,
      handledPickIds: Array.isArray(p.handledPickIds)
        ? (p.handledPickIds as unknown[]).filter((id): id is string => typeof id === 'string')
        : [],
      createdAt: now,
      updatedAt: now,
    };
    return { conversations: [conversation], activeConversationId: conversation.id };
  } catch {
    return null;
  }
}

function loadFromStorage(): ConversationState {
  if (typeof window === 'undefined') return { conversations: [], activeConversationId: null };
  let state: ConversationState = { conversations: [], activeConversationId: null };
  try {
    const raw = localStorage.getItem(conversationsStorageKey());
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        const p = parsed as Record<string, unknown>;
        if (Array.isArray(p.conversations)) {
          const parsedConversations = p.conversations.filter(isConversation).map((conversation) => ({
            ...conversation,
            handledPickIds: conversation.handledPickIds.filter((id): id is string => typeof id === 'string'),
          }));
          state = {
            conversations: parsedConversations,
            activeConversationId: typeof p.activeConversationId === 'string' ? p.activeConversationId : null,
          };
        }
      }
    }
  } catch {
    // JSON corrupto o localStorage inaccesible — se arranca de cero.
  }
  // La migración del formato viejo (una sola conversación) es del ámbito
  // real: dentro del sandbox el historial de ejemplo es la única fuente, y
  // nunca debe tocarse (ni consumirse) la clave del formato viejo real.
  if (!isDemoModeEnabled()) {
    const migrated = migrateLegacySingleChat();
    if (migrated && state.conversations.length === 0) state = migrated;
  }
  return dropIfExpired(state);
}

function persist(state: ConversationState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(conversationsStorageKey(), JSON.stringify(state));
  } catch {
    // localStorage lleno o inaccesible — el chat sigue funcionando en memoria.
  }
}

/** Semillas de "chats ya creados" que el sandbox muestra en Recientes (pedido explícito del usuario, 2026-09-15: "simula la creación de chats, en el sandbox... me refiero a los chats"). Viven SIEMPRE bajo la clave demo (`conversationsStorageKey`) — nunca tocan el historial real. Las respuestas describen capacidades reales del producto, sin claims de backend real (mismo criterio de honestidad del sandbox que en demo-data.ts). */
const DEMO_CHAT_SEEDS: ReadonlyArray<{ user: string; assistant: string }> = [
  {
    user: '¿Cómo mido las compras en GA4?',
    assistant:
      'Para medir las compras en GA4 creo un tag de Google Analytics 4 para el evento "purchase" y lo disparo en la página de confirmación de compra. ¿Quieres que lo arme? Quedaría en Pendientes para pasar QA antes de publicarse.',
  },
  {
    user: 'Agrega un tag para cuando alguien hace clic en el botón de cotizar',
    assistant:
      'Listo. Quedó armado el tag de GA4 para el evento "cotizar" con un trigger de clic en el botón de cotizar. Va a aparecer en Pendientes, pasa QA y solo después se publica.',
  },
  {
    user: 'La vista previa no muestra mis tags',
    assistant:
      'Estás en el modo demo, así que la vista previa real no se puede ejecutar aquí: la selección visual usa la cuenta de GTM que tengas conectada. Lo que sí puedo hacer es dejar los tags armados y listos para QA. En el modo normal, el preview se abre desde Pendientes.',
  },
];

function seedDemoChatConversations(): void {
  if (!isDemoModeEnabled() || state.conversations.length > 0) return;
  const now = Date.now();
  const minute = 60_000;
  const conversations: StoredConversation[] = DEMO_CHAT_SEEDS.map((seed, index) => {
    const messages = [
      { id: `demo-user-${index}`, role: 'user', parts: [{ type: 'text', text: seed.user }] },
      { id: `demo-assistant-${index}`, role: 'assistant', parts: [{ type: 'text', text: seed.assistant }] },
    ] as unknown as ChatUIMessage[];
    const age = (DEMO_CHAT_SEEDS.length - 1 - index) * 25 * minute;
    return {
      id: makeConversationId(),
      title: firstVisibleUserText(messages) || DEFAULT_CONVERSATION_TITLE,
      messages,
      handledPickIds: [],
      createdAt: now - age,
      updatedAt: now - age,
    };
  });
  state = { conversations, activeConversationId: conversations[0]?.id ?? null };
  persist(state);
}

let state: ConversationState = loadFromStorage();
if (isDemoModeEnabled()) seedDemoChatConversations();

const listeners = new Set<() => void>();

/** Sólo sube cuando el USUARIO cambia de conversación (o arranca una nueva) — NO cuando el turno en curso materializa su propio borrador en una conversación. El chat-panel distingue así "switch de conversación" de "se guardó lo que ya estaba escribiendo". */
let switchNonce = 0;

// Al alternar el sandbox se recarga TODO el store desde la clave del alcance
// correspondiente (real vs demo) y se re-siembran los chats de ejemplo cuando
// se vuelve a activar — mismo criterio de reset que resetDemoData() en
// demo-data.ts. Se sube switchNonce para que el chat-panel cargue la
// conversación activa del nuevo alcance como si fuera un switch del usuario
// (y al salir del sandbox, vuelva a mostrar el historial real).
subscribeDemoMode(() => {
  if (isDemoModeEnabled()) {
    try {
      localStorage.removeItem(DEMO_CHAT_CONVERSATIONS_KEY);
    } catch {
      // localStorage inaccesible — la semilla queda solo en memoria.
    }
  }
  state = loadFromStorage();
  if (isDemoModeEnabled()) seedDemoChatConversations();
  switchNonce++;
  emit();
});

export function getConversationSwitchNonce(): number {
  return switchNonce;
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function setState(next: ConversationState): void {
  state = next;
  persist(state);
  emit();
}

export function subscribeConversationStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Fija el usuario dueño del historial: recarga el estado desde SU clave de
 * storage (y lo notifica), así que al cambiar de cuenta la UI no muestra el
 * historial de la anterior.
 */
export function setConversationOwner(userId: string | null): void {
  if (conversationOwner === userId) return;
  conversationOwner = userId;
  state = loadFromStorage();
  // Cuenta un cambio de conversación: sin esto el panel seguía mostrando los
  // mensajes de la cuenta anterior y el siguiente turno los guardaba en la nueva.
  switchNonce++;
  setState({ ...state });
}

export function getConversationState(): ConversationState {
  return state;
}

export function getConversationOwner(): string | null {
  return conversationOwner;
}

/**
 * Reemplaza la lista con el resultado de sincronizar (escritorio). No genera
 * avisos de sincronización. Si la conversación abierta se eliminó en otro equipo,
 * el chat vuelve a un borrador nuevo.
 */
export function applySyncedConversations(conversations: StoredConversation[]): void {
  if (isDemoModeEnabled()) return;
  const next = dropIfExpired({ conversations, activeConversationId: state.activeConversationId });
  if (state.activeConversationId !== null && next.activeConversationId === null) switchNonce += 1;
  setState(next);
}

/**
 * Snapshot para el render del servidor: el store vive en `localStorage`, así que
 * en SSR siempre está vacío. Sin este tercer argumento, React exige
 * `getServerSnapshot` y cualquier render en servidor de estos componentes
 * revienta (auditoría 2026-09-19).
 */
function getServerConversationState(): ConversationState {
  return { conversations: [], activeConversationId: null };
}

export function useConversationStore(): ConversationState {
  return useSyncExternalStore(subscribeConversationStore, getConversationState, getServerConversationState);
}

/** Abre el chat en un borrador nuevo. La conversación real nace recién en `saveActiveTurn` con el primer mensaje. */
export function startNewConversation(): void {
  if (state.activeConversationId === null) return;
  switchNonce++;
  setState({ ...state, activeConversationId: null });
}

export function openConversation(id: string): void {
  if (state.activeConversationId === id) return;
  switchNonce++;
  setState({ ...state, activeConversationId: id });
}

/** Persiste el turno terminado del chat activo. Si no había conversación (borrador), la crea con el primer mensaje como título. */
export function saveActiveTurn(turn: {
  messages: ChatUIMessage[];
  handledPickIds: string[];
  /**
   * Conversación a la que pertenece el turno, capturada al ENVIAR. Sin esto, si el
   * usuario cambiaba de conversación mientras la IA respondía, el turno se guardaba
   * en la conversación nueva (corrupción de historial, auditoría 2026-09-19).
   * `undefined` = la activa (llamadas internas); `null` = crear una nueva.
   */
  conversationId?: string | null;
}): void {
  const now = Date.now();
  const destino = turn.conversationId === undefined ? state.activeConversationId : turn.conversationId;
  const existeDestino = destino !== null && state.conversations.some((conversation) => conversation.id === destino);
  if (!existeDestino) {
    const conversation: StoredConversation = {
      id: makeConversationId(),
      title: firstVisibleUserText(turn.messages) || DEFAULT_CONVERSATION_TITLE,
      messages: turn.messages,
      handledPickIds: turn.handledPickIds,
      createdAt: now,
      updatedAt: now,
    };
    setState({ conversations: [conversation, ...state.conversations], activeConversationId: conversation.id });
    notifySync({ type: 'changed', id: conversation.id });
    return;
  }
  setState({
    ...state,
    conversations: state.conversations.map((conversation) =>
      conversation.id === destino
        ? { ...conversation, messages: turn.messages, handledPickIds: turn.handledPickIds, updatedAt: now }
        : conversation
    ),
  });
  notifySync({ type: 'changed', id: destino });
}

export function deleteConversation(id: string): void {
  const conversations = state.conversations.filter((conversation) => conversation.id !== id);
  const eraLaActiva = state.activeConversationId === id;
  setState({
    conversations,
    activeConversationId: eraLaActiva ? null : state.activeConversationId,
  });
  // Borrar la conversación activa tiene que VACIAR el chat: sin esto los mensajes
  // borrados seguían en pantalla y el próximo turno resucitaba la conversación
  // (auditoría 2026-09-19).
  if (eraLaActiva) switchNonce += 1;
  notifySync({ type: 'deleted', id, at: Date.now() });
}

export function reopenConversation(id: string): void {
  setState({
    ...state,
    conversations: state.conversations.map((conversation) =>
      conversation.id === id ? { ...conversation, reopenedAt: Date.now(), changedAt: Date.now() } : conversation
    ),
  });
  notifySync({ type: 'changed', id });
}

export function renameConversation(id: string, title: string): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  setState({
    ...state,
    conversations: state.conversations.map((conversation) =>
      conversation.id === id ? { ...conversation, title: trimmed, changedAt: Date.now() } : conversation
    ),
  });
  notifySync({ type: 'changed', id });
}

/** Solo para tests: recarga el estado en memoria desde el storage, como si el módulo recién se importara (equivale a un reload). Con el storage limpio del `beforeEach` queda un borrador nuevo. Los listeners ya no existen porque cada test monta/desmonta. */
export function resetConversationStoreForTests(): void {
  state = loadFromStorage();
  switchNonce = 0;
}