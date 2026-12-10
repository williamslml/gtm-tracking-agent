/**
 * Una sola cuenta de Google por persona: la del correo de su cuenta de GTM Tracking Agent
 * (docs/SECURITY.md §25, decisión del 2026-12-05). En pruebas se admite cualquiera.
 */
import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { AppError } from '../lib/errors.js';
import { anyGoogleAccountAllowed, emailFromAccessToken, isAccepted } from './account.js';
import { callStape, type StapeCall } from './gateway.js';
import { StoredOAuthProvider } from './oauth-provider.js';
import { stapeRedirectUrl } from './redirect.js';
import { STAPE_SERVERS, stapeServerUrl, type StapeServer } from './servers.js';
import { deleteRecord, readRecord, updateRecord } from './store.js';

const PENDING_TTL_MS = 10 * 60_000;

type Pending = { userId: string; email: string; server: StapeServer; expiresAt: number };

/** `auth` del SDK, sustituible en pruebas. */
export type Authorize = (
  provider: OAuthClientProvider,
  options: { serverUrl: URL; authorizationCode?: string }
) => Promise<'AUTHORIZED' | 'REDIRECT'>;

export type ConnectionState = 'connected' | 'disconnected' | 'reconnect';

export function createConnections(authorize: Authorize = auth, call: StapeCall = callStape) {
  const pending = new Map<string, Pending>();

  function prune(): void {
    for (const [state, value] of pending) if (value.expiresAt <= Date.now()) pending.delete(state);
  }

  /** Devuelve la dirección de autorización, o `null` si ya estaba autorizado. */
  async function begin(userId: string, email: string, server: StapeServer): Promise<{ authorizationUrl: string | null }> {
    prune();
    const state = randomBytes(32).toString('base64url');
    const provider = new StoredOAuthProvider(userId, server, stapeRedirectUrl(), state);
    // Se descarta el acceso anterior para que Google vuelva a pedir la cuenta.
    await provider.invalidateCredentials('tokens');
    await updateRecord(userId, (record) => {
      delete record[server]?.lastError;
    });
    // El escritorio usa un puerto distinto en cada arranque: si el registro
    // guardado apunta a otra dirección de retorno, hay que registrarse de nuevo.
    const registered = await provider.clientInformation();
    if (registered && 'redirect_uris' in registered && !registered.redirect_uris.includes(provider.redirectUrl)) {
      await provider.invalidateCredentials('client');
    }
    const result = await authorize(provider, { serverUrl: stapeServerUrl(server) });
    if (result === 'AUTHORIZED') return { authorizationUrl: null };
    if (!provider.authorizationUrl) throw new AppError('EXTERNAL_SERVICE_ERROR', 'Stape no indicó cómo autorizar la conexión.');
    pending.set(state, { userId, email, server, expiresAt: Date.now() + PENDING_TTL_MS });
    return { authorizationUrl: provider.authorizationUrl.href };
  }

  /** El `state` es aleatorio, de un solo uso y vence: es lo que identifica a la persona en el retorno. */
  async function finish(state: string, code: string): Promise<{ server: StapeServer }> {
    prune();
    const request = pending.get(state);
    pending.delete(state);
    if (!request) throw new AppError('VALIDATION_ERROR', 'La autorización venció. Vuelve a conectar desde la aplicación.');
    const provider = new StoredOAuthProvider(request.userId, request.server, stapeRedirectUrl(), state);
    const result = await authorize(provider, { serverUrl: stapeServerUrl(request.server), authorizationCode: code });
    if (result !== 'AUTHORIZED') throw new AppError('EXTERNAL_SERVICE_ERROR', 'No se completó la autorización con Stape.');
    await verifyAccount(request.userId, request.email, request.server);
    return { server: request.server };
  }

  /** Tag Manager informa el correo con una herramienta; Analytics, dentro del acceso. */
  async function authorizedEmail(userId: string, server: StapeServer): Promise<string | null> {
    if (server === 'ga4') return emailFromAccessToken((await readRecord(userId)).ga4?.tokens?.access_token);
    const status = (await call('sync', userId, 'gtm', 'gtm_auth_status')) as { email?: unknown };
    return typeof status.email === 'string' ? status.email : null;
  }

  /** Si la cuenta no es la del correo de la persona, se descarta el acceso (salvo en pruebas). */
  async function verifyAccount(userId: string, email: string, server: StapeServer): Promise<void> {
    let used: string | null;
    try {
      used = await authorizedEmail(userId, server);
    } catch (error) {
      await disconnect(userId, server);
      throw error;
    }
    const verified = used?.trim().toLowerCase() === email.trim().toLowerCase();
    if (!verified && !anyGoogleAccountAllowed()) {
      const which = used ? `Autorizaste con ${used}.` : 'No se pudo comprobar con qué cuenta autorizaste.';
      const message = `${which} Solo se admite ${email}, el correo de tu cuenta. Si necesitas ver otras cuentas, pide que le den acceso a ese correo.`;
      await disconnect(userId, server);
      await updateRecord(userId, (record) => {
        record[server] = { lastError: message };
      });
      throw new AppError(server === 'gtm' ? 'GTM_PERMISSION_DENIED' : 'GA4_PERMISSION_DENIED', message);
    }
    await updateRecord(userId, (record) => {
      record[server] = { ...record[server], email: used ?? undefined, verified };
    });
  }

  async function status(userId: string): Promise<Record<StapeServer, ConnectionState>> {
    const record = await readRecord(userId);
    const stateOf = (server: StapeServer): ConnectionState => {
      const credentials = record[server];
      if (credentials?.needsReconnect) return 'reconnect';
      if (!credentials?.tokens) return 'disconnected';
      // Una conexión hecha en pruebas con otra cuenta hay que repetirla en producción.
      return isAccepted(credentials) ? 'connected' : 'reconnect';
    };
    return { gtm: stateOf('gtm'), ga4: stateOf('ga4') };
  }

  /** Con qué cuenta quedó cada servicio conectado. */
  async function accounts(userId: string): Promise<Partial<Record<StapeServer, string>>> {
    const record = await readRecord(userId);
    return Object.fromEntries(
      STAPE_SERVERS.flatMap((server) => {
        const credentials = record[server];
        if (!credentials?.tokens) return [];
        const email = credentials.email ?? (server === 'ga4' ? emailFromAccessToken(credentials.tokens.access_token) : null);
        return email ? [[server, email]] : [];
      })
    );
  }

  /** Motivo del último rechazo de cada servicio. En pruebas no se rechazan cuentas: lo guardado ya no aplica. */
  async function errors(userId: string): Promise<Partial<Record<StapeServer, string>>> {
    if (anyGoogleAccountAllowed()) return {};
    const record = await readRecord(userId);
    return Object.fromEntries(STAPE_SERVERS.flatMap((server) => (record[server]?.lastError ? [[server, record[server].lastError]] : [])));
  }

  /**
   * Borra el acceso guardado de un servicio y lo que se sincronizó de él; el otro
   * no cambia. El permiso en Google lo retira la persona desde su cuenta.
   */
  async function disconnect(userId: string, server: StapeServer): Promise<void> {
    const record = await updateRecord(userId, (current) => {
      delete current[server];
      if (current.snapshot) current.snapshot[server] = [];
    });
    if (!STAPE_SERVERS.some((other) => record[other]?.tokens)) await deleteRecord(userId);
  }

  return { begin, finish, status, accounts, errors, disconnect };
}

export const connections = createConnections();
