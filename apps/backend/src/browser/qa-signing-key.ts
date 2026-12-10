/**
 * Clave Ed25519 con la que el backend de escritorio firma los enlaces de QA manual (`?tracker_qa=`) y de
 * selección visual (`?tracker_pick=`). Ver ARCHITECTURE.md 7.9 y 7.10 y SECURITY.md §30.
 *
 * En escritorio el backend corre en `127.0.0.1`, así que un sitio público no puede preguntarle si una firma es
 * válida. Por eso firma con una clave asimétrica: la privada nunca sale de este equipo
 * (`GTM_AGENT_DATA_DIR/qa-signing-key.pem`, permisos 0600) y la pública se registra en el Worker de cada espacio
 * de la persona (`PUT /v1/qa/keys`), que es quien verifica en público.
 *
 * Se genera una sola vez y se reutiliza. Nunca se registra en logs ni se devuelve la privada.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const QA_SIGNING_KEY_FILE = 'qa-signing-key.pem';

export interface QaSigningKey {
  /** base64url de los primeros 16 bytes del SHA-256 de la clave pública cruda. */
  keyId: string;
  /** Clave pública cruda (32 bytes) en base64url. */
  publicKey: string;
  privateKey: KeyObject;
  publicKeyObject: KeyObject;
}

let cached: { file: string; key: QaSigningKey } | null = null;

function keyFile(): string {
  return path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), QA_SIGNING_KEY_FILE);
}

/** Identificador corto de una clave pública Ed25519 cruda: el mismo que calcula el Worker. */
export function qaKeyIdFor(rawPublicKey: Buffer): string {
  return createHash('sha256').update(rawPublicKey).digest().subarray(0, 16).toString('base64url');
}

function describe(privateKey: KeyObject): QaSigningKey {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('La clave de firma de QA no es Ed25519.');
  const publicKeyObject = createPublicKey(privateKey);
  const jwk = publicKeyObject.export({ format: 'jwk' }) as { x?: string };
  const raw = Buffer.from(jwk.x ?? '', 'base64url');
  if (raw.length !== 32) throw new Error('La clave pública de QA no es válida.');
  return { keyId: qaKeyIdFor(raw), publicKey: raw.toString('base64url'), privateKey, publicKeyObject };
}

function readExisting(file: string): QaSigningKey | null {
  let pem: string;
  try {
    pem = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return describe(createPrivateKey(pem));
}

/**
 * Escritura atómica: archivo temporal propio (`wx`, 0600) y `rename`. Si otro proceso ya dejó una clave, se
 * conserva esa y se descarta la nueva, así dos arranques simultáneos terminan con la misma.
 */
function createKey(file: string): QaSigningKey {
  mkdirSync(path.dirname(file), { recursive: true });
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, pem, { mode: 0o600, flag: 'wx' });
  try {
    const existing = readExisting(file);
    if (existing) return existing;
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return readExisting(file) ?? describe(privateKey);
}

/** La clave de este equipo: la lee de la carpeta de datos o la crea la primera vez. */
export function getQaSigningKey(): QaSigningKey {
  const file = keyFile();
  if (cached?.file === file) return cached.key;
  const key = readExisting(file) ?? createKey(file);
  cached = { file, key };
  return key;
}

/** Solo para pruebas: olvida la clave en memoria (por ejemplo, al cambiar `GTM_AGENT_DATA_DIR`). */
export function resetQaSigningKeyCache(): void {
  cached = null;
}

/** Firma Ed25519 en base64url. */
export function signWithQaKey(message: string): string {
  return sign(null, Buffer.from(message, 'utf8'), getQaSigningKey().privateKey).toString('base64url');
}

/** Comprueba una firma hecha con la clave de este equipo. */
export function verifyWithQaKey(message: string, signature: string): boolean {
  try {
    const bytes = Buffer.from(signature, 'base64url');
    if (bytes.length !== 64) return false;
    return verify(null, Buffer.from(message, 'utf8'), getQaSigningKey().publicKeyObject, bytes);
  } catch {
    return false;
  }
}
