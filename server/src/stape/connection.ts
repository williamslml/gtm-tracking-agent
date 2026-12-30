/** Conexión de la persona con Tag Manager y Analytics. Las dos deben usar la misma cuenta de Google. */
import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { AppError } from '../lib/errors.js';
import { emailFromAccessToken, sameAccount } from './account.js';
import { openCallbackServer, type CallbackServer } from './callback-server.js';
import { callStape, reconnectError, type StapeCall } from './gateway.js';
import { StoredOAuthProvider } from './oauth-provider.js';
import { STAPE_SERVERS, stapeServerUrl, type StapeServer } from './servers.js';
import { deleteRecord, readRecord, setAsideUnreadableRecord, updateRecord, type GoogleRecord } from './store.js';

const PENDING_TTL_MS = 10 * 60_000;

/** `auth` del SDK, sustituible en pruebas. */
export type Authorize = (
  provider: OAuthClientProvider,
  options: { serverUrl: URL; authorizationCode?: string }
) => Promise<'AUTHORIZED' | 'REDIRECT'>;

export type ConnectionState = 'connected' | 'disconnected' | 'reconnect';

export interface ConnectionAttempt {
  authorizationUrl: string;
  /** Termina cuando la persona autoriza; falla si vence o lo rechaza. */
  completed: Promise<{ email: string }>;
}

export function createConnections(authorize: Authorize = auth, call: StapeCall = callStape) {
  const open = new Map<StapeServer, { receiver: CallbackServer; abandon: (error: AppError) => void }>();

  /** Cierra la espera en curso y avisa a quien la esperaba; si no, quedaría esperando para siempre. */
  function stopWaiting(server: StapeServer): void {
    const waiting = open.get(server);
    open.delete(server);
    waiting?.receiver.close();
    waiting?.abandon(
      new AppError('VALIDATION_ERROR', 'Se canceló la autorización en curso. Vuelve a conectar cuando quieras.')
    );
  }

  async function begin(server: StapeServer): Promise<ConnectionAttempt> {
    stopWaiting(server);
    await setAsideUnreadableRecord();
    const state = randomBytes(32).toString('base64url');
    let resolve!: (value: { email: string }) => void;
    let reject!: (error: unknown) => void;
    const completed = new Promise<{ email: string }>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    // Quien llama puede no esperar el resultado: se consulta después con el estado.
    completed.catch(() => undefined);

    const receiver = await openCallbackServer({
      state,
      ttlMs: PENDING_TTL_MS,
      onCode: async (code) => {
        try {
          resolve({ email: await finish(server, receiver.redirectUrl, state, code) });
        } catch (error) {
          reject(error);
          throw error;
        }
      },
      onAbandoned: reject,
    });
    const waiting = { receiver, abandon: reject };
    open.set(server, waiting);
    try {
      const provider = new StoredOAuthProvider(server, receiver.redirectUrl, state);
      // Se descarta el acceso anterior para que Google vuelva a pedir la cuenta.
      await provider.invalidateCredentials('tokens');
      // El puerto cambia en cada intento: el registro anterior apunta a otra dirección de retorno.
      const registered = await provider.clientInformation();
      if (registered && !('redirect_uris' in registered && registered.redirect_uris.includes(receiver.redirectUrl))) {
        await provider.invalidateCredentials('client');
      }
      await authorize(provider, { serverUrl: stapeServerUrl(server) });
      const url = provider.authorizationUrl;
      if (!url || url.protocol !== 'https:')
        throw new AppError('EXTERNAL_SERVICE_ERROR', 'Stape no indicó cómo autorizar la conexión.');
      return { authorizationUrl: url.href, completed };
    } catch (error) {
      receiver.close();
      if (open.get(server) === waiting) open.delete(server);
      reject(error);
      throw error;
    }
  }

  async function finish(server: StapeServer, redirectUrl: string, state: string, code: string): Promise<string> {
    const provider = new StoredOAuthProvider(server, redirectUrl, state);
    const result = await authorize(provider, { serverUrl: stapeServerUrl(server), authorizationCode: code });
    if (result !== 'AUTHORIZED')
      throw new AppError('EXTERNAL_SERVICE_ERROR', 'No se completó la autorización con Stape.');
    try {
      const email = await authorizedEmail(server);
      if (!email) {
        throw new AppError(
          server === 'gtm' ? 'GTM_PERMISSION_DENIED' : 'GA4_PERMISSION_DENIED',
          'No se pudo comprobar con qué cuenta de Google autorizaste. Vuelve a conectar.'
        );
      }
      await updateRecord((record) => {
        record[server] = { ...record[server], email };
        // Lo leído antes puede ser de otra cuenta: se vuelve a leer con esta.
        if (record.snapshot) record.snapshot[server] = [];
      });
      return email;
    } catch (error) {
      await forget(server);
      throw error;
    }
  }

  /** Tag Manager informa el correo con una herramienta; Analytics, dentro del acceso. */
  async function authorizedEmail(server: StapeServer): Promise<string | null> {
    if (server === 'ga4') return emailFromAccessToken((await readRecord()).ga4?.tokens?.access_token);
    const status = (await call('sync', 'gtm', 'gtm_auth_status')) as { email?: unknown };
    return typeof status.email === 'string' ? status.email : null;
  }

  async function status(): Promise<Record<StapeServer, { state: ConnectionState; email: string | null }>> {
    let record: GoogleRecord;
    try {
      record = await readRecord();
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'CREDENTIALS_UNREADABLE')) throw error;
      record = { gtm: { needsReconnect: true }, ga4: { needsReconnect: true } };
    }
    const of = (server: StapeServer) => {
      const credentials = record[server];
      const state: ConnectionState = credentials?.needsReconnect
        ? 'reconnect'
        : credentials?.tokens && credentials.email
          ? 'connected'
          : 'disconnected';
      return { state, email: credentials?.email ?? null };
    };
    return { gtm: of('gtm'), ga4: of('ga4') };
  }

  /** Correo conectado en Tag Manager, o un error que pide conectar. */
  async function requireGtmEmail(): Promise<string> {
    const { gtm } = await status();
    if (gtm.state !== 'connected' || !gtm.email) throw reconnectError('gtm');
    return gtm.email;
  }

  /** Para lo que combina GTM y GA4: con cuentas distintas se mezclarían datos de clientes distintos. */
  async function requireSameAccount(): Promise<void> {
    const { gtm, ga4 } = await status();
    if (gtm.state !== 'connected' || !gtm.email) throw reconnectError('gtm');
    if (ga4.state !== 'connected' || !ga4.email) throw reconnectError('ga4');
    if (!sameAccount(gtm.email, ga4.email)) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Tag Manager usa ${gtm.email} y Analytics usa ${ga4.email}. Conecta los dos con la misma cuenta de Google para continuar.`
      );
    }
  }

  /** Borra el acceso guardado en este equipo. El permiso en Google lo retira la persona. */
  async function disconnect(server: StapeServer): Promise<void> {
    stopWaiting(server);
    await setAsideUnreadableRecord();
    await forget(server);
  }

  async function forget(server: StapeServer): Promise<void> {
    const record = await updateRecord((current) => {
      delete current[server];
      if (current.snapshot) current.snapshot[server] = [];
    });
    if (!STAPE_SERVERS.some((other) => record[other]?.tokens)) await deleteRecord();
  }

  /** Deja de esperar una autorización en curso, sin tocar un acceso ya guardado. */
  function cancel(server: StapeServer): void {
    stopWaiting(server);
  }

  function closeAll(): void {
    for (const server of [...open.keys()]) stopWaiting(server);
  }

  return { begin, status, requireGtmEmail, requireSameAccount, disconnect, cancel, closeAll };
}

export const connections = createConnections();
