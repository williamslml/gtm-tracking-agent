/**
 * Cifrado de las credenciales de Stape: AES-256-GCM con una clave generada en este
 * equipo. La clave se guarda protegida con DPAPI y solo existe en claro en memoria.
 * Límite real: otro programa de la misma cuenta de Windows podría pedirle lo mismo
 * a DPAPI (docs/SECURITY.md).
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dataDir, dataPath } from './data-dir.js';
import { windowsProtector, type KeyProtector } from './dpapi.js';
import { AppError } from './errors.js';
import { withProcessLock } from './process-lock.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;

let protector: KeyProtector = windowsProtector;
let cached: { file: string; payload: string; key: Promise<Buffer> } | null = null;

const keyFile = () => dataPath('credentials.key');

async function readPayload(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function unprotectKey(payload: string): Promise<Buffer> {
  const key = await protector.unprotect(Buffer.from(payload, 'base64'));
  if (key.length !== KEY_LENGTH) throw unreadable();
  return key;
}

/** Abrir la clave con Windows es lento: se guarda en memoria mientras el archivo siga siendo el mismo. */
function openKey(file: string, payload: string): Promise<Buffer> {
  if (cached?.file === file && cached.payload === payload) return cached.key;
  const key = unprotectKey(payload);
  cached = { file, payload, key };
  key.catch(() => {
    if (cached?.key === key) cached = null;
  });
  return key;
}

async function createKey(file: string): Promise<Buffer> {
  const key = randomBytes(KEY_LENGTH);
  await mkdir(dataDir(), { recursive: true });
  const payload = (await protector.protect(key)).toString('base64');
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await rename(temporary, file);
  cached = { file, payload, key: Promise.resolve(key) };
  return key;
}

/** El archivo se mira cada vez: otra sesión pudo apartar la clave y crear otra. */
async function resolveKey(): Promise<Buffer> {
  const file = keyFile();
  const payload = await readPayload(file);
  if (payload !== null) return openKey(file, payload);
  // Otra sesión puede estar creándola: se vuelve a mirar con el turno tomado.
  return withProcessLock('credentials-key', async () => {
    const created = await readPayload(file);
    return created === null ? createKey(file) : openKey(file, created);
  });
}

const unreadable = () =>
  new AppError(
    'CREDENTIALS_UNREADABLE',
    'No se pudieron abrir las credenciales guardadas. Vuelve a conectar tu cuenta de Google.'
  );

/** Devuelve `iv:authTag:ciphertext`, cada parte en base64. */
export async function encrypt(plaintext: string): Promise<string> {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, await resolveKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64')).join(':');
}

export async function decrypt(payload: string): Promise<string> {
  const key = await resolveKey();
  const [iv, authTag, ciphertext] = payload.split(':').map((part) => Buffer.from(part, 'base64'));
  if (!iv || !authTag || !ciphertext || iv.length !== IV_LENGTH || authTag.length !== 16) throw unreadable();
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw unreadable();
  }
}

/** Aparta una clave que Windows ya no puede abrir para poder crear otra. No la borra. */
export async function setAsideKey(): Promise<void> {
  cached = null;
  await rename(keyFile(), `${keyFile()}.unreadable-${Date.now()}`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export function setKeyProtectorForTests(next: KeyProtector | null): void {
  protector = next ?? windowsProtector;
  cached = null;
}
