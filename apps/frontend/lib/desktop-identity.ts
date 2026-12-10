/**
 * Cuenta de la app de escritorio. Todo pasa por el proceso principal: ahí se
 * derivan las claves y se guarda la sesión. La interfaz nunca ve la clave de
 * la cuenta, solo el resultado de cada operación.
 */
import type { AccountNotices, DesktopIdentityApi, IdentityFailure, IdentitySession } from './desktop-api';
import { APP_NAME } from './app-name';
import { MIN_PASSWORD_LENGTH, normalizeEmail } from './account-rules';
import { spaceErrorMessage } from './space-client';

const GENERIC_ERROR = 'No se pudo completar la solicitud. Inténtalo nuevamente.';

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'Correo o contraseña incorrectos.',
  email_domain_not_allowed: 'Usa tu cuenta de Gmail o el correo de tu empresa.',
  invalid_email: 'Revisa el correo e inténtalo nuevamente.',
  network_error: 'No se pudo conectar. Revisa tu conexión e inténtalo nuevamente.',
  password_too_short: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`,
  passwords_do_not_match: 'Las contraseñas no coinciden. Escríbelas de nuevo.',
  invalid_reset_link: 'El enlace no es válido o ya venció. Pide uno nuevo a la persona propietaria de tu espacio.',
  // Código del espacio (`/v1/auth/reset`) y del proceso principal (enlace que no se puede leer).
  reset_link_expired_or_used: 'El enlace ya se usó o venció. Pide uno nuevo a la persona propietaria de tu espacio.',
  invalid_link: 'El enlace no es válido. Cópialo completo o pide uno nuevo a la persona propietaria de tu espacio.',
  email_mismatch: 'El enlace es para otro correo. Usa el correo al que llegó o pide uno nuevo a la persona propietaria de tu espacio.',
  device_already_registered: 'Este equipo ya está registrado en el espacio con otra cuenta. Cierra esa sesión e inténtalo nuevamente.',
  invalid_password: 'La contraseña es demasiado larga. Usa una más corta.',
  invalid_name: 'Escribe tu nombre con hasta 100 caracteres.',
  locked: 'Confirma tu contraseña para continuar.',
  no_session: 'Tu sesión terminó. Inicia sesión para continuar.',
  account_exists: 'Ya tienes una cuenta con este correo. Inicia sesión con tu contraseña.',
  no_spaces_left: 'Ya no formas parte de ningún espacio. Pide una invitación a la persona propietaria de uno.',
  same_password: 'Esa es tu contraseña actual. Escribe la que usabas antes.',
};

/** Texto para mostrar de un código de error de la cuenta. */
export function identityErrorMessage(code: string, retryAfterSeconds?: number): string {
  if (code === 'try_later') {
    return retryAfterSeconds && retryAfterSeconds > 0
      ? `Hubo demasiados intentos. Espera ${Math.ceil(retryAfterSeconds)} segundos e inténtalo nuevamente.`
      : 'Hubo demasiados intentos. Espera unos minutos e inténtalo nuevamente.';
  }
  return MESSAGES[code] ?? spaceErrorMessage(code) ?? GENERIC_ERROR;
}

export class IdentityError extends Error {
  constructor(public readonly code: string, public readonly retryAfterSeconds?: number) {
    super(identityErrorMessage(code, retryAfterSeconds));
    this.name = 'IdentityError';
  }
}

function identityApi(): DesktopIdentityApi {
  const api = window.desktopBridge?.identity;
  if (!api) throw new Error(`Abre ${APP_NAME} en tu equipo para iniciar sesión.`);
  return api;
}

/** Quita el prefijo con el que Electron envuelve los errores del proceso principal. */
function cleanMessage(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '';
}

/** Ejecuta una operación y convierte cualquier rechazo en `IdentityError` o en un mensaje legible. */
async function call<T>(operation: (api: DesktopIdentityApi) => Promise<T>): Promise<Exclude<T, IdentityFailure>> {
  let result: T;
  try {
    result = await operation(identityApi());
  } catch (error) {
    if (error instanceof IdentityError) throw error;
    throw new Error(cleanMessage(error) || GENERIC_ERROR);
  }
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const failure = result as unknown as IdentityFailure;
    throw new IdentityError(failure.error || 'request_failed', failure.retryAfterSeconds);
  }
  return result as Exclude<T, IdentityFailure>;
}

export const getIdentitySession = (): Promise<IdentitySession> => call((api) => api.session());

/** `remember: false` cierra la sesión la próxima vez que se abra la app. */
export async function signIn(email: string, password: string, remember = true): Promise<{ spaces: number }> {
  const result = await call((api) => api.signIn({ email: email.trim(), password, remember }));
  clearTokenCache();
  return { spaces: result.spaces };
}

export async function signUp(email: string, password: string): Promise<void> {
  await call((api) => api.signUp({ email: email.trim(), password }));
  clearTokenCache();
}

export async function unlock(password: string): Promise<void> {
  await call((api) => api.unlock({ password }));
}

export async function setProfile(displayName: string): Promise<void> {
  await call((api) => api.setProfile({ displayName: displayName.trim() }));
  // El nombre viaja en el token: el siguiente pedido al backend usa uno nuevo.
  clearTokenCache();
}

export async function acceptInvitation(input: { link: string; email: string; password: string; displayName: string }) {
  const result = await call((api) => api.acceptInvitation({ ...input, link: input.link.trim(), email: input.email.trim(), displayName: input.displayName.trim() }));
  clearTokenCache();
  return result;
}

export async function resetPassword(link: string, password: string): Promise<void> {
  await call((api) => api.resetPassword({ link: link.trim(), password }));
  clearTokenCache();
}

export const getAccountNotices = (): Promise<AccountNotices> => call((api) => api.notices());

export async function dismissAccountNotices(): Promise<void> {
  await call((api) => api.dismissNotices());
}

export async function updateOldPassword(password: string): Promise<{ updated: number; stale: number }> {
  const result = await call((api) => api.updateOldPassword({ password }));
  return { updated: result.updated, stale: result.stale };
}

export async function signOut(): Promise<void> {
  clearTokenCache();
  await call((api) => api.signOut());
}

/** Enlace para restablecer la contraseña, generado por quien organiza el espacio. */
// `relay-app` es el protocolo del nombre anterior: los enlaces ya enviados siguen sirviendo.
export const isResetLink = (value: string): boolean => /^(?:gtm-tracking-agent|relay-app):\/\/reset(?:[/?]|$)/i.test(value.trim());

/** Correo que trae el enlace de invitación, si lo trae. */
export function invitationEmail(link: string): string {
  try {
    const email = new URL(link.trim()).searchParams.get('email');
    return email ? normalizeEmail(email) : '';
  } catch {
    return '';
  }
}

// --- Token local para el backend -------------------------------------------

/** Se pide uno nuevo un minuto antes de que venza. */
const TOKEN_MARGIN_MS = 60_000;
let cachedToken: { value: string; expiresAt: number } | null = null;
let pendingToken: Promise<string> | null = null;

function tokenExpiry(token: string): number {
  try {
    const payload = token.split('.')[1] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '='));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function clearTokenCache(): void {
  cachedToken = null;
  pendingToken = null;
}

/** Token para el backend local. Se reutiliza hasta un minuto antes de su vencimiento. */
export async function getBackendToken(): Promise<string | null> {
  if (cachedToken && cachedToken.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cachedToken.value;
  const api = window.desktopBridge?.identity;
  if (!api) return null;
  pendingToken ??= api.token().finally(() => { pendingToken = null; });
  try {
    const value = await pendingToken;
    if (!value) return null;
    cachedToken = { value, expiresAt: tokenExpiry(value) };
    return value;
  } catch {
    // Sin sesión no hay token: el backend responde que falta iniciar sesión.
    return null;
  }
}
