/**
 * Espacio que sirve el SDK de una propiedad. El proceso principal de Electron firma una atestación del espacio
 * activo de la persona (su origen sale del directorio local de espacios, nunca de la interfaz) y el backend la
 * verifica (`apps/backend/src/gtm/sdk-space-routes.ts`). Sin escritorio o sin espacio activo no hay atestación.
 */
import { api } from './api-client';
import { normalizeEmail } from './account-rules';

export const SPACE_ATTESTATION_HEADER = 'x-gtm-agent-space-attestation';

/** Mismo lugar donde `useDesktopSpaces` guarda el espacio elegido. */
const selectionKey = (uid: string) => `active-space.${uid}`;

/** Atestación del espacio activo, o `null` si no hay (web, sin sesión o sin espacio elegido). */
export async function activeSpaceAttestation(): Promise<string | null> {
  const identity = typeof window === 'undefined' ? undefined : window.desktopBridge?.identity;
  if (!identity?.spaceAttestation) return null;
  try {
    const email = (await identity.session()).account?.email;
    const key = email ? window.localStorage.getItem(selectionKey(normalizeEmail(email))) : null;
    return key ? await identity.spaceAttestation({ key }) : null;
  } catch {
    return null;
  }
}

/** Encabezados con la atestación del espacio activo (vacíos si no hay). */
export async function spaceAttestationHeaders(): Promise<Record<string, string>> {
  const token = await activeSpaceAttestation();
  return token ? { [SPACE_ATTESTATION_HEADER]: token } : {};
}

/** Asocia la propiedad al espacio activo. `false` si no hay espacio activo que asociar. */
export async function linkActiveSpace(propertyAlias: string): Promise<boolean> {
  const headers = await spaceAttestationHeaders();
  if (!headers[SPACE_ATTESTATION_HEADER]) return false;
  await api.put(`/properties/${encodeURIComponent(propertyAlias)}/sdk-space`, undefined, { headers });
  return true;
}
