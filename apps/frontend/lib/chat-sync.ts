/**
 * Sincronización del historial de chat entre los equipos de la persona (solo
 * escritorio). El proceso principal cifra cada conversación antes de enviarla al
 * Worker del espacio, así que ni el resto del espacio, ni quien organiza, ni
 * Cloudflare pueden leerla. En la web no hace nada.
 *
 * - Al iniciar, al volver a la ventana y cada pocos minutos: sube lo pendiente y
 *   trae lo que cambió desde la última vez. Gana la copia más nueva
 *   (`conversationVersion`).
 * - Cada cambio local (turno, renombrar, reabrir, eliminar) queda pendiente en
 *   `localStorage` y se sube poco después, así un corte de red no lo pierde.
 */
import { useSyncExternalStore } from 'react';
import {
  applySyncedConversations,
  conversationVersion,
  getConversationOwner,
  getConversationState,
  isConversation,
  setConversationSyncListener,
  subscribeConversationStore,
  type ConversationSyncEvent,
  type StoredConversation,
} from './chat-conversations';
import { isDemoModeEnabled } from './demo-mode';
import type { DesktopChatsApi } from './desktop-api';

const META_KEY = 'chat-sync';
const FLUSH_DELAY_MS = 1500;
const PERIOD_MS = 3 * 60 * 1000;
/** Motivos que no se muestran: no hay sesión, falta la contraseña o todavía no hay espacio. */
const QUIET_ERRORS = new Set(['signed_out', 'locked', 'no_space']);

/** `at` distingue cada cambio: si llega otro mientras se sube, el pendiente no se descarta. */
export type PendingChange = { op: 'put'; at: number } | { op: 'delete'; at: number };
export type PendingChanges = Record<string, PendingChange>;

interface SyncMeta {
  syncId: string | null;
  since: string;
  pending: PendingChanges;
}

export interface RemoteChanges {
  conversations: unknown[];
  deleted: Array<{ id: string; updatedAt: number }>;
}

/**
 * Aplica lo que llegó de otros equipos sobre la lista local. Una eliminación
 * gana si es igual o más nueva que la copia local; una conversación remota gana
 * si es más nueva, salvo que haya una eliminación local pendiente posterior.
 */
export function mergeRemoteChanges(local: StoredConversation[], remote: RemoteChanges, pending: PendingChanges): StoredConversation[] {
  const byId = new Map(local.map((conversation) => [conversation.id, conversation]));
  for (const removal of remote.deleted) {
    const current = byId.get(removal.id);
    if (current && conversationVersion(current) <= removal.updatedAt) byId.delete(removal.id);
  }
  for (const candidate of remote.conversations) {
    if (!isConversation(candidate)) continue;
    const pendingChange = pending[candidate.id];
    if (pendingChange?.op === 'delete' && pendingChange.at >= conversationVersion(candidate)) continue;
    const current = byId.get(candidate.id);
    if (!current || conversationVersion(candidate) > conversationVersion(current)) {
      byId.set(candidate.id, { ...candidate, handledPickIds: candidate.handledPickIds.filter((id) => typeof id === 'string') });
    }
  }
  return [...byId.values()];
}

type SyncStatus = { failed: boolean; notice: 'history_reset' | null };
let status: SyncStatus = { failed: false, notice: null };
const statusListeners = new Set<() => void>();

function setStatus(next: Partial<SyncStatus>): void {
  const merged = { ...status, ...next };
  if (merged.failed === status.failed && merged.notice === status.notice) return;
  status = merged;
  for (const listener of [...statusListeners]) listener();
}

const SERVER_STATUS: SyncStatus = { failed: false, notice: null };

export function useChatSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    () => status,
    () => SERVER_STATUS
  );
}

const desktopChats = (): DesktopChatsApi | null =>
  typeof window !== 'undefined' && window.desktopBridge?.isDesktop === true ? window.desktopBridge.chats ?? null : null;

const metaKey = (owner: string) => `${META_KEY}:${owner}`;

function readMeta(owner: string): SyncMeta {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(metaKey(owner)) ?? 'null');
    if (value && typeof value === 'object') {
      const meta = value as Partial<SyncMeta>;
      return {
        syncId: typeof meta.syncId === 'string' ? meta.syncId : null,
        since: typeof meta.since === 'string' && /^[0-9]{1,16}$/.test(meta.since) ? meta.since : '0',
        pending: meta.pending && typeof meta.pending === 'object' ? meta.pending : {},
      };
    }
  } catch {
    // Se arranca de cero: la próxima sincronización trae todo.
  }
  return { syncId: null, since: '0', pending: {} };
}

function writeMeta(owner: string, meta: SyncMeta): void {
  try {
    localStorage.setItem(metaKey(owner), JSON.stringify(meta));
  } catch {
    // localStorage lleno: lo pendiente se vuelve a detectar al traer todo.
  }
}

let started = false;
let running: Promise<void> = Promise.resolve();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastOwner: string | null = null;
let changeCounter = 0;
let periodTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribeStore: (() => void) | null = null;
const onFocus = () => void syncChatHistory();

/** Marca única y creciente para cada cambio pendiente. */
const changeStamp = () => Date.now() * 1000 + (changeCounter++ % 1000);

function recordChange(event: ConversationSyncEvent): void {
  const owner = getConversationOwner();
  if (!owner) return;
  const meta = readMeta(owner);
  meta.pending[event.id] = event.type === 'deleted' ? { op: 'delete', at: event.at } : { op: 'put', at: changeStamp() };
  writeMeta(owner, meta);
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void syncChatHistory({ pull: false });
  }, FLUSH_DELAY_MS);
}

/** Sube lo pendiente. Devuelve false si hubo un fallo que conviene mostrar. */
async function flush(api: DesktopChatsApi, owner: string): Promise<boolean> {
  const meta = readMeta(owner);
  for (const [id, change] of Object.entries(meta.pending)) {
    let result;
    if (change.op === 'delete') {
      result = await api.remove({ id, deletedAt: change.at });
    } else {
      const conversation = getConversationState().conversations.find((item) => item.id === id);
      result = conversation ? await api.push(conversation) : { ok: true as const, applied: false };
    }
    if (!result.ok && result.error !== 'too_large') return QUIET_ERRORS.has(result.error);
    // Hecho, o demasiado grande para sincronizar: queda solo en este equipo.
    const latest = readMeta(owner);
    // Si cambió otra vez mientras se subía, se mantiene pendiente.
    const now = latest.pending[id];
    if (now && now.op === change.op && now.at === change.at) delete latest.pending[id];
    writeMeta(owner, latest);
  }
  return true;
}

async function run(options: { pull: boolean }): Promise<void> {
  const api = desktopChats();
  const owner = getConversationOwner();
  if (!api || !owner || isDemoModeEnabled()) return;
  const flushed = await flush(api, owner);
  if (!flushed) {
    setStatus({ failed: true });
    return;
  }
  if (!options.pull) {
    setStatus({ failed: false });
    return;
  }
  const meta = readMeta(owner);
  const result = await api.pull({ since: meta.since, ...(meta.syncId ? { syncId: meta.syncId } : {}) });
  if (!result.ok) {
    setStatus({ failed: !QUIET_ERRORS.has(result.error) });
    return;
  }
  // La sesión cambió mientras tanto: no se mezclan historiales.
  if (getConversationOwner() !== owner || isDemoModeEnabled()) return;
  const next = readMeta(owner);
  if (result.restarted) {
    // Otra clave u otro espacio: lo de este equipo se vuelve a subir.
    for (const conversation of getConversationState().conversations) next.pending[conversation.id] ??= { op: 'put', at: changeStamp() };
  }
  next.since = result.next;
  next.syncId = result.syncId;
  applySyncedConversations(mergeRemoteChanges(getConversationState().conversations, result, next.pending));
  writeMeta(owner, next);
  setStatus({ failed: false, ...(result.notice ? { notice: result.notice } : {}) });
  if (Object.keys(next.pending).length > 0) {
    const pushed = await flush(api, owner);
    if (!pushed) setStatus({ failed: true });
  }
}

/** Sube lo pendiente y, salvo `pull: false`, trae lo nuevo. Una sincronización a la vez. */
export function syncChatHistory(options: { pull?: boolean } = {}): Promise<void> {
  const task = () => run({ pull: options.pull !== false }).catch(() => setStatus({ failed: true }));
  running = running.then(task, task);
  return running;
}

export function dismissChatSyncNotice(): void {
  setStatus({ notice: null });
}

/** Arranca la sincronización en escritorio. Se puede llamar varias veces. */
export function startChatSync(): void {
  if (started || !desktopChats()) return;
  started = true;
  setConversationSyncListener(recordChange);
  lastOwner = getConversationOwner();
  unsubscribeStore = subscribeConversationStore(() => {
    const owner = getConversationOwner();
    if (owner === lastOwner) return;
    lastOwner = owner;
    setStatus({ failed: false, notice: null });
    if (owner) void syncChatHistory();
  });
  window.addEventListener('focus', onFocus);
  periodTimer = setInterval(() => void syncChatHistory(), PERIOD_MS);
  if (lastOwner) void syncChatHistory();
}

/** Solo para pruebas. */
export function resetChatSyncForTests(): void {
  started = false;
  running = Promise.resolve();
  status = { failed: false, notice: null };
  lastOwner = null;
  setConversationSyncListener(null);
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (periodTimer) clearInterval(periodTimer);
  periodTimer = null;
  unsubscribeStore?.();
  unsubscribeStore = null;
  if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus);
}
