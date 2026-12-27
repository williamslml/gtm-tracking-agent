/** Con qué cuenta de Google quedó cada conexión. */
import type { ServerCredentials } from './store.js';

export function isConnected(credentials: ServerCredentials | undefined): boolean {
  return Boolean(credentials?.tokens) && !credentials?.needsReconnect;
}

/**
 * El servidor de Analytics incluye el correo dentro del acceso que entrega. La firma no se
 * puede comprobar (la clave es de Stape): se confía en él porque llega directamente de Stape.
 */
export function emailFromAccessToken(accessToken: string | undefined): string | null {
  const payload = accessToken?.split('.')[1];
  if (!payload) return null;
  try {
    const { upstream_claims: claims } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      upstream_claims?: { email?: unknown; verified_email?: unknown };
    };
    return typeof claims?.email === 'string' && claims.verified_email === true ? claims.email : null;
  } catch {
    return null;
  }
}

export const sameAccount = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
