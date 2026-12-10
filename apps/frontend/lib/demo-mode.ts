/**
 * Store del modo DEMO — fuera de React a propósito: `lib/api-client.ts`
 * (`request<T>()`) no es un hook, así que no puede leer un Context. Mismo
 * criterio que `next-themes` (persistencia en localStorage + notificación a
 * quien esté suscrito), pero implementado a mano acá porque no hay ninguna
 * librería de theming/flags ya instalada para reusar.
 *
 * Pedido explícito: modo demo con datos ficticios e interactivo, visible
 * SOLO para esta cuenta — nunca debe tocar el backend real mientras está
 * activo (ver lib/demo-data.ts para el "backend falso").
 */
// El correo vive en la configuración local (`NEXT_PUBLIC_DEMO_MODE_EMAIL`), nunca en el código: el repositorio es público.
// Sin configurar, nadie ve el modo demo.
export const DEMO_MODE_ALLOWED_EMAIL = (process.env.NEXT_PUBLIC_DEMO_MODE_EMAIL ?? '').trim().toLowerCase() || null;

const STORAGE_KEY = 'demo-mode';

let enabled = false;
const listeners = new Set<() => void>();

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readInitial(): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    return storage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined') {
  enabled = readInitial();
}

export function isDemoModeEnabled(): boolean {
  return enabled;
}

export function setDemoMode(next: boolean): void {
  enabled = next;
  const storage = getStorage();
  if (!storage) {
    for (const listener of listeners) listener();
    return;
  }
  try {
    storage.setItem(STORAGE_KEY, String(next));
  } catch {
    // localStorage puede fallar (modo privado, cuota) — el modo demo sigue
    // funcionando en memoria para esta pestaña, solo no persiste al recargar.
  }
  for (const listener of listeners) listener();
}

export function subscribeDemoMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
