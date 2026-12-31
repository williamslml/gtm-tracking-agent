/**
 * Stape cambia la llave de renovación en cada uso. Si varias consultas (o
 * dos sesiones de Claude) renuevan a la vez, las que llegan tarde la dan
 * por inválida. Por eso renueva una sola, antes de que el acceso venza.
 */
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { withProcessLock } from '../lib/process-lock.js';
import { NO_REDIRECT, StoredOAuthProvider } from './oauth-provider.js';
import { stapeServerUrl, type StapeServer } from './servers.js';
import { readRecord, type ServerCredentials } from './store.js';

const MARGIN_MS = 2 * 60_000;
const LOCK_WAIT_MS = 20_000;

export function needsRefresh(credentials: ServerCredentials | undefined, now = Date.now()): boolean {
  const lifetime = credentials?.tokens?.expires_in;
  if (!credentials?.tokens?.refresh_token || !lifetime || !credentials.obtainedAt) return false;
  return now >= credentials.obtainedAt + lifetime * 1000 - MARGIN_MS;
}

type Renew = (server: StapeServer) => Promise<void>;

const renewWithStape: Renew = async (server) => {
  await auth(new StoredOAuthProvider(server, NO_REDIRECT), { serverUrl: stapeServerUrl(server) });
};

export function createRefresher(renew: Renew = renewWithStape) {
  const running = new Map<string, Promise<void>>();

  return function ensureFresh(server: StapeServer): Promise<void> {
    let current = running.get(server);
    if (!current) {
      current = (async () => {
        if (!needsRefresh((await readRecord())[server])) return;
        await withProcessLock(
          `renovar-${server}`,
          async () => {
            // Otro proceso pudo renovar mientras se esperaba el candado.
            if (needsRefresh((await readRecord())[server])) await renew(server);
          },
          { waitMs: LOCK_WAIT_MS }
        );
      })().finally(() => running.delete(server));
      running.set(server, current);
    }
    return current;
  };
}

export const ensureFresh = createRefresher();
