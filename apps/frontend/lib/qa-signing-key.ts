/**
 * Clave con la que el backend local firma los enlaces de QA manual y de selección visual en escritorio
 * (ARCHITECTURE.md 7.9 y 7.10). El Worker del espacio verifica esas firmas en público, así que necesita la clave pública de
 * este equipo: el proceso principal de Electron la lee de la carpeta de datos y la registra con el dispositivo
 * (`PUT /v1/qa/keys`). La interfaz solo pide que ocurra.
 *
 * Nunca rompe la app: sin escritorio, sin espacio o con el espacio sin actualizar, devuelve `false` y el enlace
 * simplemente no verificará hasta que se registre.
 */
import { api } from './api-client';
import { normalizeEmail } from './account-rules';

/** Mismo lugar donde `useDesktopSpaces` guarda el espacio elegido. */
const selectionKey = (uid: string) => `active-space.${uid}`;

/** Registros ya hechos en esta sesión (`<espacio>:<clave>`), para no repetirlos en cada enlace. */
const registered = new Set<string>();

async function activeSpaceKey(): Promise<string | null> {
  const identity = window.desktopBridge?.identity;
  if (!identity) return null;
  const email = (await identity.session()).account?.email;
  return email ? window.localStorage.getItem(selectionKey(normalizeEmail(email))) : null;
}

/** Registra la clave de este equipo en el espacio indicado (o en el activo). `true` si quedó registrada. */
export async function registerQaSigningKey(spaceKey?: string | null): Promise<boolean> {
  const bridge = typeof window === 'undefined' ? undefined : window.desktopBridge;
  if (!bridge?.registerQaKey) return false;
  try {
    const key = spaceKey ?? (await activeSpaceKey());
    if (!key) return false;
    // El backend crea la clave la primera vez; el proceso principal la lee del disco.
    const { keyId } = await api.get<{ keyId: string; publicKey: string }>('/qa/signing-key');
    if (registered.has(`${key}:${keyId}`)) return true;
    const result = await bridge.registerQaKey({ key });
    if (!result.ok || result.keyId !== keyId) return false;
    registered.add(`${key}:${keyId}`);
    return true;
  } catch {
    return false;
  }
}

/** Solo para pruebas. */
export function resetQaSigningKeyRegistrations(): void {
  registered.clear();
}
