/**
 * «Corregir» desde Catálogo o Monitoreo: deja el primer mensaje para que el
 * chat lo envíe en una conversación nueva al abrirse. Vive en
 * `sessionStorage` (solo esta pestaña) y se consume una sola vez.
 */
const HANDOFF_KEY = 'chat-pending-handoff';
/** Un pedido que nadie consumió en este tiempo ya no se envía solo. */
const HANDOFF_TTL_MS = 5 * 60 * 1000;

export interface ChatHandoff {
  text: string;
  propertyAlias: string;
  createdAt: number;
}

function isHandoff(value: unknown): value is ChatHandoff {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.text === 'string' &&
    candidate.text.trim().length > 0 &&
    typeof candidate.propertyAlias === 'string' &&
    typeof candidate.createdAt === 'number'
  );
}

export function saveChatHandoff(handoff: Omit<ChatHandoff, 'createdAt'>, now: number = Date.now()): void {
  try {
    window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ ...handoff, createdAt: now }));
  } catch {
    // Sin storage no hay forma de pasar el mensaje: el chat abre vacío.
  }
}

/** Lo devuelve y lo borra. `null` si no hay, venció o está dañado. */
export function consumeChatHandoff(now: number = Date.now()): ChatHandoff | null {
  try {
    const raw = window.sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(HANDOFF_KEY);
    const parsed = JSON.parse(raw) as unknown;
    if (!isHandoff(parsed) || now - parsed.createdAt > HANDOFF_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}
