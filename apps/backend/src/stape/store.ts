/**
 * Acceso a Stape y última sincronización de cada persona, en un archivo cifrado
 * por usuario. Ninguna herramienta del modelo lee este módulo.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import type { StapeServer } from './servers.js';

export interface ServerCredentials {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** Cuándo se recibió el acceso, para renovarlo antes de que venza. */
  obtainedAt?: number;
  codeVerifier?: string;
  /** La autorización dejó de valer y hay que repetirla. */
  needsReconnect?: boolean;
  /** Correo con el que se autorizó, cuando el servidor lo informa. */
  email?: string;
  /** Se comprobó que es el correo de la cuenta de GTM Tracking Agent. */
  verified?: boolean;
  /** Por qué se rechazó el último intento, para mostrarlo en la aplicación. */
  lastError?: string;
}

export interface GoogleSnapshot {
  syncedAt: string;
  gtm: Array<{ accountId: string; name: string; containers: Array<{ containerId: string; publicId: string; name: string }> }>;
  ga4: Array<{ accountId: string; name: string; properties: Array<{ propertyId: string; name: string }> }>;
}

export type UserRecord = Partial<Record<StapeServer, ServerCredentials>> & { snapshot?: GoogleSnapshot };

function directory(): string {
  return path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'stape');
}

function fileFor(userId: string): string {
  return path.join(directory(), `${createHash('sha256').update(userId, 'utf8').digest('hex')}.enc`);
}

export async function readRecord(userId: string): Promise<UserRecord> {
  let payload: string;
  try {
    payload = await readFile(fileFor(userId), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  return JSON.parse(decrypt(payload)) as UserRecord;
}

/** En Windows el reemplazo falla si otro proceso está leyendo el archivo: se reintenta. */
async function replaceFile(temporary: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
        await rm(temporary, { force: true });
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Las escrituras de una misma persona se aplican en orden y de forma atómica. */
export function updateRecord(userId: string, change: (record: UserRecord) => void): Promise<UserRecord> {
  const run = async (): Promise<UserRecord> => {
    const record = await readRecord(userId);
    change(record);
    await mkdir(directory(), { recursive: true });
    const target = fileFor(userId);
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, encrypt(JSON.stringify(record)), { encoding: 'utf8', mode: 0o600 });
    await replaceFile(temporary, target);
    return record;
  };
  const next = (queues.get(userId) ?? Promise.resolve()).then(run, run);
  queues.set(userId, next);
  return next;
}

export async function deleteRecord(userId: string): Promise<void> {
  await (queues.get(userId) ?? Promise.resolve()).catch(() => undefined);
  await rm(fileFor(userId), { force: true });
}
