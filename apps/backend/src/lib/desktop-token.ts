/**
 * Verificación del token local de la app de escritorio. Lo firma el proceso
 * principal de Electron con una clave Ed25519 propia de este equipo; la clave
 * pública queda en `GTM_AGENT_DATA_DIR/identity/session-public.jwk`. Formato:
 * `base64url(header).base64url(payload).base64url(firma)`, header
 * `{ alg: "EdDSA", typ: "gtm-agent-local+jwt" }` y payload
 * `{ iss: "gtm-agent-desktop", sub, email, name, iat, exp }` con vida máxima de 10 min.
 * El token nunca se loguea.
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors.js';

export const DESKTOP_TOKEN_ISSUER = 'gtm-agent-desktop';
const MAX_LIFETIME_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;
const MAX_TOKEN_LENGTH = 4096;
const MAX_KEY_FILE_BYTES = 1024;

export interface DesktopIdentity {
  /** sha256 hex del correo normalizado. */
  accountId: string;
  email: string;
  name: string | null;
}

let cached: { file: string; mtimeMs: number; size: number; key: KeyObject } | null = null;

/** Solo para tests. */
export function resetDesktopKeyCache(): void {
  cached = null;
}

export function sessionPublicKeyPath(): string {
  return path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'identity', 'session-public.jwk');
}

function invalid(): AppError {
  return new AppError('UNAUTHORIZED', 'Tu sesión venció. Inicia sesión para continuar.');
}

/** Lee la clave pública en cada cambio del archivo: el proceso principal la crea o la rota al cerrar sesión. */
async function publicKey(): Promise<KeyObject> {
  const file = sessionPublicKeyPath();
  let info;
  try {
    info = await stat(file);
  } catch {
    throw invalid();
  }
  if (cached && cached.file === file && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.key;
  if (!info.isFile() || info.size > MAX_KEY_FILE_BYTES) throw invalid();
  try {
    const jwk = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)) {
      throw new Error('clave pública no válida');
    }
    // Solo la parte pública, aunque el archivo traiga más campos.
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
    cached = { file, mtimeMs: info.mtimeMs, size: info.size, key };
    return key;
  } catch {
    throw invalid();
  }
}

function decodeSegment(segment: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Se rechaza abajo.
  }
  throw invalid();
}

const isInteger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

/** Tipos de token que firma el proceso principal: la sesión local y la atestación de un espacio. Un tipo nunca vale como el otro. */
const SESSION_TOKEN_TYPE = 'gtm-agent-local+jwt';
const SPACE_ATTESTATION_TYPE = 'gtm-agent-space+jwt';

async function verifyEnvelope(token: string, expectedType: string): Promise<DesktopIdentity & { payload: Record<string, unknown> }> {
  if (!token || token.length > MAX_TOKEN_LENGTH) throw invalid();
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) throw invalid();
  const [encodedHeader, encodedPayload, signature] = parts as [string, string, string];

  const header = decodeSegment(encodedHeader);
  // Algoritmo y tipo fijos: nunca se eligen según lo que diga el token.
  if (header.alg !== 'EdDSA' || header.typ !== expectedType || header.crit !== undefined) throw invalid();
  const key = await publicKey();
  if (!verify(null, Buffer.from(`${encodedHeader}.${encodedPayload}`), key, Buffer.from(signature, 'base64url'))) {
    throw invalid();
  }

  const payload = decodeSegment(encodedPayload);
  const now = Math.floor(Date.now() / 1000);
  const { sub, email, name, iat, exp } = payload;
  if (
    payload.iss !== DESKTOP_TOKEN_ISSUER ||
    !isInteger(iat) || !isInteger(exp) ||
    iat > now + CLOCK_SKEW_SECONDS ||
    exp <= iat || exp - iat > MAX_LIFETIME_SECONDS ||
    now > exp + CLOCK_SKEW_SECONDS ||
    typeof email !== 'string' || email.length > 254 || email !== email.trim().toLowerCase() ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    // La cuenta local es el hash del correo: si no coinciden, el token no es de esta app.
    typeof sub !== 'string' || sub !== createHash('sha256').update(email, 'utf8').digest('hex') ||
    (name !== null && name !== undefined && (typeof name !== 'string' || name.length > 100))
  ) {
    throw invalid();
  }

  return { accountId: sub, email, name: typeof name === 'string' && name.trim() ? name.trim() : null, payload };
}

export async function verifyDesktopToken(token: string): Promise<DesktopIdentity> {
  const { accountId, email, name } = await verifyEnvelope(token, SESSION_TOKEN_TYPE);
  return { accountId, email, name };
}

/** Espacio al que la persona asoció una propiedad, atestiguado por el proceso principal a partir de su directorio local de espacios. */
export interface SpaceAttestation {
  email: string;
  /** Origen del Worker del espacio (`https://<worker>.<cuenta>.workers.dev`). */
  spaceOrigin: string;
}

/**
 * Atestación `gtm-agent-space+jwt`: la firma el proceso principal con la misma clave de la sesión, para un espacio
 * que la persona tiene en este equipo (`spc` = su origen). Dura como máximo 10 minutos y no sirve como token de
 * sesión (otro `typ`). El backend nunca toma el origen de un cuerpo, de un parámetro ni del modelo.
 */
export async function verifySpaceAttestation(token: string): Promise<SpaceAttestation> {
  const { email, payload } = await verifyEnvelope(token, SPACE_ATTESTATION_TYPE);
  const spaceOrigin = payload.spc;
  let origin: URL;
  try {
    origin = new URL(String(spaceOrigin));
  } catch {
    throw invalid();
  }
  if (
    typeof spaceOrigin !== 'string' || origin.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)+workers\.dev$/i.test(origin.hostname) ||
    origin.username || origin.password || origin.port || origin.pathname !== '/' || origin.search || origin.hash ||
    origin.origin !== spaceOrigin
  ) {
    throw invalid();
  }
  return { email, spaceOrigin };
}
