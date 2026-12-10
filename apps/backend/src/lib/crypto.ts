/**
 * Cifrado en reposo de API keys de modelos de IA (AES-256-GCM, `crypto`
 * nativo de Node) — ver SECURITY.md 15.4 y TECH_STACK.md 3.6.
 * `CREDENTIALS_ENCRYPTION_KEY` (ver ENVIRONMENT.md) debe ser una clave de
 * 32 bytes codificada en base64, ej. generada con `openssl rand -base64 32`.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AppError } from './errors.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function resolveKey(): Buffer {
  const raw = process.env.CREDENTIALS_ENCRYPTION_KEY;
  if (!raw) {
    throw new AppError('CONFIG_ERROR', 'CREDENTIALS_ENCRYPTION_KEY no está configurada (ver ENVIRONMENT.md)');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new AppError(
      'CONFIG_ERROR',
      'CREDENTIALS_ENCRYPTION_KEY debe decodificar a 32 bytes (AES-256). Genera una con `openssl rand -base64 32`.'
    );
  }
  return key;
}

/** Devuelve `iv:authTag:ciphertext`, cada parte en base64. */
export function encrypt(plaintext: string): string {
  const key = resolveKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext].map((buf) => buf.toString('base64')).join(':');
}

export function decrypt(payload: string): string {
  const key = resolveKey();
  const [ivB64, authTagB64, ciphertextB64] = payload.split(':');
  if (!ivB64 || !authTagB64 || !ciphertextB64) {
    throw new AppError('CONFIG_ERROR', 'Payload cifrado con formato inválido (se esperaba "iv:authTag:ciphertext")');
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(authTagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextB64, 'base64')), decipher.final()]).toString('utf8');
}

/** `sk-ant-••••1234` — nunca se muestra completa después de guardarla (SECURITY.md 15.4). */
export function maskApiKey(apiKey: string): string {
  if (apiKey.length <= 8) return '••••';
  const prefixLength = Math.min(7, apiKey.length - 4);
  return `${apiKey.slice(0, prefixLength)}${'•'.repeat(4)}${apiKey.slice(-4)}`;
}
