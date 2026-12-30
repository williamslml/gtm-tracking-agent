/**
 * Acceso a Google mediante Stape y última lista de cuentas, en un archivo cifrado.
 * Hay un solo perfil por equipo. Ninguna herramienta devuelve lo que lee este módulo.
 */
import { renameSync, rmSync } from 'node:fs';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { decrypt, encrypt, setAsideKey } from '../lib/crypto.js';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import { withProcessLock } from '../lib/process-lock.js';
import { readTextIfExists, writeTextAtomic } from '../store/atomic-file.js';
import type { StapeServer } from './servers.js';

export interface ServerCredentials {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** Cuándo se recibió el acceso, para renovarlo antes de que venza. */
  obtainedAt?: number;
  codeVerifier?: string;
  /** La autorización dejó de valer y hay que repetirla. */
  needsReconnect?: boolean;
  /** Correo con el que se autorizó. */
  email?: string;
}

export interface GoogleSnapshot {
  syncedAt: string;
  gtm: Array<{
    accountId: string;
    name: string;
    containers: Array<{ containerId: string; publicId: string; name: string }>;
  }>;
  ga4: Array<{ accountId: string; name: string; properties: Array<{ propertyId: string; name: string }> }>;
}

export type GoogleRecord = Partial<Record<StapeServer, ServerCredentials>> & { snapshot?: GoogleSnapshot };

const file = () => dataPath('google.enc');

export async function readRecord(): Promise<GoogleRecord> {
  const payload = readTextIfExists(file());
  return payload ? (JSON.parse(await decrypt(payload)) as GoogleRecord) : {};
}

/** Las escrituras se aplican en orden, también entre dos sesiones de Claude. */
export function updateRecord(change: (record: GoogleRecord) => void): Promise<GoogleRecord> {
  return withProcessLock('google-record', async () => {
    const record = await readRecord();
    change(record);
    writeTextAtomic(file(), await encrypt(JSON.stringify(record)));
    return record;
  });
}

/** Aparta un acceso que ya no se puede abrir, para poder conectar de nuevo. No lo borra. */
export function setAsideUnreadableRecord(): Promise<void> {
  return withProcessLock('google-record', async () => {
    try {
      await readRecord();
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'CREDENTIALS_UNREADABLE')) throw error;
      // Si la clave todavía sirve, el dañado era solo el archivo. Si Windows no contesta, no se aparta nada.
      const isKeyBroken = await encrypt('').then(
        () => false,
        (failure: unknown) => {
          if (failure instanceof AppError && failure.code === 'CREDENTIALS_UNREADABLE') return true;
          throw failure;
        }
      );
      renameSync(file(), `${file()}.unreadable-${Date.now()}`);
      if (isKeyBroken) await setAsideKey();
    }
  });
}

export function deleteRecord(): Promise<void> {
  return withProcessLock('google-record', async () => rmSync(file(), { force: true }));
}
