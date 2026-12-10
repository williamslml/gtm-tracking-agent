/**
 * Borrador del formulario guiado del primer mensaje (pedido explícito): si
 * el usuario completó campos pero todavía no envió, eso tiene que sobrevivir
 * a un refresh o a navegar a otra pantalla y volver — nunca perder lo ya
 * escrito. `sessionStorage` (no `localStorage`) a propósito: es un borrador
 * de ESTA pestaña/sesión de navegación, no algo que deba seguir disponible
 * si cierran el navegador y vuelven otro día. Nunca guarda el estado de UI
 * transitorio (diálogos abiertos, texto de búsqueda) — solo lo que compone
 * el mensaje final.
 */
export interface FirstMessageDraft {
  selectedEventId: string;
  description: string;
  locationReference: string;
  pages: string[];
  repeatsAcrossPages: boolean;
  checkedParams: Record<string, boolean>;
  fixedValues: Record<string, string>;
  interactionType: string;
  /**
   * Tipo de elemento del último chip tocado (ver `DESCRIPTION_CHIPS`), para
   * que el mensaje pueda armar la oración activa aunque el usuario recargue.
   * Opcional a propósito: un borrador guardado antes de este campo no lo
   * tiene y el composer cae a la frase del usuario tal cual.
   */
  elementKind?: string;
  /**
   * La primera URL la completó la app con el dominio de la propiedad (no la
   * escribió la persona): al restaurar se sigue actualizando si cambia la
   * propiedad activa.
   */
  firstPageAuto?: boolean;
}

const DRAFT_STORAGE_KEY = 'chat-first-message-draft';

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}

/** Guarda de forma del borrador: todo lo que consume el formulario tiene que existir. */
function isFirstMessageDraft(value: unknown): value is FirstMessageDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Record<string, unknown>;
  const textos = ['selectedEventId', 'description', 'locationReference', 'interactionType'];
  if (!textos.every((campo) => typeof draft[campo] === 'string')) return false;
  if (typeof draft.repeatsAcrossPages !== 'boolean') return false;
  if (!Array.isArray(draft.pages) || draft.pages.some((page) => typeof page !== 'string')) return false;
  for (const campo of ['checkedParams', 'fixedValues']) {
    const mapa = draft[campo];
    if (!mapa || typeof mapa !== 'object' || Array.isArray(mapa)) return false;
    const valores = Object.values(mapa as Record<string, unknown>);
    if (!valores.every((entrada) => typeof entrada === 'boolean' || typeof entrada === 'string')) return false;
  }
  return true;
}

export function loadFirstMessageDraft(): FirstMessageDraft | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.sessionStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    // El borrador viene de sessionStorage: puede estar manipulado o quedar de una
    // versión anterior. Sin esta guarda, un `pages`/`checkedParams` con la forma
    // equivocada hacía crashear el formulario (auditoría 2026-09-19).
    return isFirstMessageDraft(parsed) ? parsed : null;
  } catch (error) {
    // Storage inaccesible (modo privado, cupo lleno): se degrada sin romper, pero
    // con traza para poder diagnosticarlo (auditoría 2026-09-19).
    console.warn(`[chat-draft] storage no disponible`, error);
    return null;
  }
}

/** sessionStorage puede fallar (modo privado, cupo lleno) — el borrador es una comodidad, nunca algo crítico que deba romper el formulario. */
export function saveFirstMessageDraft(draft: FirstMessageDraft): void {
  if (!isBrowser()) return;
  try {
    window.sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // ver comentario de arriba
  }
}

export function clearFirstMessageDraft(): void {
  if (!isBrowser()) return;
  try {
    window.sessionStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ver comentario de saveFirstMessageDraft
  }
}

/** Un borrador con todos los campos en su default no vale la pena guardar ni restaurar — equivale a no tener ninguno. */
export function isEmptyFirstMessageDraft(draft: FirstMessageDraft): boolean {
  return (
    draft.selectedEventId === '' &&
    draft.description.trim() === '' &&
    draft.locationReference.trim() === '' &&
    draft.pages.every((page) => page.trim() === '') &&
    !draft.repeatsAcrossPages &&
    Object.keys(draft.checkedParams).length === 0 &&
    Object.keys(draft.fixedValues).length === 0 &&
    draft.interactionType === '' &&
    !draft.elementKind
  );
}
