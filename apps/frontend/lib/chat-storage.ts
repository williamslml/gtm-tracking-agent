/**
 * Persistencia local de historiales de chat (general y monitoreo) en
 * localStorage. Antes este código vivía duplicado dentro de
 * `monitoring-chat-widget.tsx` (load/save con TTL propio); al sumar el chat
 * general se extrae acá para que ambos compartan el mismo contrato y el mismo
 * plazo máximo de retención.
 *
 * Reglas de vida de una conversación (pedido explícito, 2026-09-15):
 * - se conserva como máximo `CHAT_RETENTION_TTL_MS` (30 días) en el navegador;
 *   al cargar, si pasó ese plazo desde el último guardado se borra sola.
 * - además se puede borrar en cualquier momento a mano: "Nueva conversación"
 *   en el chat general y "Limpiar" en el widget de monitoreo.
 * El backend no guarda conversaciones (DATABASE.md no tiene tabla para eso);
 * todo esto vive solo en el cliente y acota qué se reenvía por turno (ver
 * `trimChatHistory` en chat-transport.ts y el `.max(50)` de ai/routes.ts).
 */
export const CHAT_RETENTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const GENERAL_CHAT_KEY = 'general-chat-history';
export const MONITORING_CHAT_KEY = 'monitoring-chat-history';

export interface StoredChatState<T> {
  messages: T[];
  /** pickIds de browser_request_manual_pick ya presentados (chat general) — persisten para que un reload no re-dispare la continuación de un pick resuelto. */
  handledPickIds: string[];
  savedAt: number;
}

export function loadStoredChatState<T = unknown>(key: string): StoredChatState<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const state = parsed as Partial<StoredChatState<T>>;
    if (!Array.isArray(state.messages)) return null;
    if (typeof state.savedAt === 'number' && Date.now() - state.savedAt > CHAT_RETENTION_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return {
      messages: state.messages,
      handledPickIds: Array.isArray(state.handledPickIds) ? state.handledPickIds.filter((id) => typeof id === 'string') : [],
      savedAt: typeof state.savedAt === 'number' ? state.savedAt : Date.now(),
    };
  } catch (error) {
    // JSON corrupto o localStorage inaccesible — se arranca de cero, no romper el chat.
    // Storage inaccesible (modo privado, cupo lleno): se degrada sin romper, pero
    // con traza para poder diagnosticarlo (auditoría 2026-09-19).
    console.warn(`[chat-storage] storage no disponible`, error);
    return null;
  }
}

export function saveStoredChatState<T>(key: string, messages: T[], handledPickIds: string[] = []): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify({ messages, handledPickIds, savedAt: Date.now() } satisfies StoredChatState<T>));
  } catch {
    // localStorage lleno o inaccesible (modo privado, cuota) — el chat sigue funcionando en memoria.
  }
}

export function clearStoredChatState(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(key);
  } catch {
    // nada que limpiar si el storage no responde.
  }
}