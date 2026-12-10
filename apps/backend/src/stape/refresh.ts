/**
 * Stape cambia la llave de renovación en cada uso. Si varias consultas (o el
 * proceso de la app y el del MCP) renuevan a la vez, las que llegan tarde la dan
 * por inválida. Por eso renueva una sola, antes de que el acceso venza.
 */
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { StoredOAuthProvider } from './oauth-provider.js';
import { stapeRedirectUrl } from './redirect.js';
import { stapeServerUrl, type StapeServer } from './servers.js';
import { readRecord, type ServerCredentials } from './store.js';

const MARGIN_MS = 2 * 60_000;
const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 20_000;

export function needsRefresh(credentials: ServerCredentials | undefined, now = Date.now()): boolean {
  const lifetime = credentials?.tokens?.expires_in;
  if (!credentials?.tokens?.refresh_token || !lifetime || !credentials.obtainedAt) return false;
  return now >= credentials.obtainedAt + lifetime * 1000 - MARGIN_MS;
}

/** Candado entre procesos: crear una carpeta es atómico. */
async function withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
  const folder = path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'stape');
  const lock = path.join(folder, `${name}.lock`);
  await mkdir(folder, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age = await stat(lock).then((info) => Date.now() - info.mtimeMs).catch(() => 0);
      // Un proceso que murió no debe dejar el candado puesto para siempre.
      if (age > LOCK_STALE_MS || Date.now() > deadline) await rm(lock, { recursive: true, force: true });
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try {
    return await run();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

type Renew = (userId: string, server: StapeServer) => Promise<void>;

const renewWithStape: Renew = async (userId, server) => {
  await auth(new StoredOAuthProvider(userId, server, stapeRedirectUrl()), { serverUrl: stapeServerUrl(server) });
};

export function createRefresher(renew: Renew = renewWithStape) {
  const running = new Map<string, Promise<void>>();

  return function ensureFresh(userId: string, server: StapeServer): Promise<void> {
    const key = `${userId}:${server}`;
    let current = running.get(key);
    if (!current) {
      current = (async () => {
        if (!needsRefresh((await readRecord(userId))[server])) return;
        await withLock(`renovar-${server}`, async () => {
          // Otro proceso pudo renovar mientras se esperaba el candado.
          if (needsRefresh((await readRecord(userId))[server])) await renew(userId, server);
        });
      })().finally(() => running.delete(key));
      running.set(key, current);
    }
    return current;
  };
}

export const ensureFresh = createRefresher();
