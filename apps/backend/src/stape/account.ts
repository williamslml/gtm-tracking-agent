/**
 * Con qué cuenta de Google quedó cada conexión y cuál se admite: en producción
 * solo la del correo de la cuenta de GTM Tracking Agent; en pruebas, cualquiera.
 */
import type { ServerCredentials } from './store.js';

/** Solo para pruebas (`dev:desktop`). Sin la variable, o en producción, la regla es estricta. */
export function anyGoogleAccountAllowed(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.GTM_AGENT_GOOGLE_ANY_ACCOUNT === 'enabled';
}

/** La cuenta es la del correo de la persona, o se está en pruebas. */
export function isAccepted(credentials: ServerCredentials): boolean {
  return credentials.verified === true || anyGoogleAccountAllowed();
}

/**
 * Una conexión sin comprobar no sirve fuera de pruebas. `gtm_auth_status` queda
 * exento porque es la llamada con la que se comprueba la cuenta.
 */
export function canSend(credentials: ServerCredentials | undefined, tool: string): boolean {
  if (!credentials?.tokens || credentials.needsReconnect) return false;
  return tool === 'gtm_auth_status' || isAccepted(credentials);
}

/**
 * El servidor de Analytics incluye el correo dentro del acceso que entrega. GTM Tracking Agent
 * no puede comprobar la firma (la clave es de Stape): confía en él porque lo
 * recibe directamente de Stape, igual que confía en `gtm_auth_status`.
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
