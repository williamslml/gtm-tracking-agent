import type { Context } from 'hono';
import type { Caller, Env } from './env.js';
import { normalizeEmail as normalizeSharedEmail } from './shared/email-rules.js';

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 429 | 500 | 503;

/** Error previsto del servicio: su código (y `extra`, si lo hay) es seguro para devolver al cliente. */
export class ServiceError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: ErrorStatus = 400,
    public readonly extra: Record<string, number> = {},
  ) {
    super(code);
    this.name = 'ServiceError';
  }
}

/** Demasiados intentos: indica cuántos segundos esperar. */
export function tryLater(retryAfterSeconds: number): ServiceError {
  return new ServiceError('try_later', 429, { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) });
}

export function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256Base64Url(value: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', value)));
}

export function randomHex(bytes = 32): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) difference |= (a[i % Math.max(a.length, 1)] ?? 0) ^ (b[i % Math.max(b.length, 1)] ?? 0);
  return difference === 0;
}

/** Lee el cuerpo sin superar el límite; `null` indica que lo excede o no se pudo leer. */
export async function readLimitedBytes(request: Request, maximumBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > maximumBytes) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

/** Interpreta el cuerpo ya leído (y cubierto por la firma) como un objeto JSON. */
export function jsonBody(context: Context<Env>): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(context.get('body')));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Se informa abajo con el mismo código.
  }
  throw new ServiceError('invalid_request', 400);
}

/** Misma normalización que el directorio, el escritorio y la interfaz (`shared/email-rules.js`). */
export function normalizeEmail(value: unknown): string {
  const email = normalizeSharedEmail(value);
  if (!email) throw new ServiceError('invalid_email', 400);
  return email;
}

/**
 * Si el escritorio indica el correo con el que derivó la clave, tiene que ser el
 * del enlace. Así un enlace con el correo alterado o ausente no gasta la
 * invitación ni deja una credencial que la persona no puede reproducir.
 */
export function assertEmailMatchesIfGiven(value: unknown, expected: string): void {
  if (value === undefined) return;
  if (normalizeEmail(value) !== expected) throw new ServiceError('email_mismatch', 409);
}

export function optionalName(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length <= 100 ? value.trim() || null : null;
}

export function requireOwner(caller: Caller): void {
  if (caller.role !== 'owner') throw new ServiceError('owner_required', 403);
}

export type AuditActor = { memberId: string; deviceId: string };

const AUDIT_COLUMNS = 'INSERT INTO audit_events (id, actor_member_id, actor_device_id, action, details, created_at)';

export function auditStatement(db: D1Database, actor: AuditActor, action: string, details: object, now: number) {
  return db.prepare(`${AUDIT_COLUMNS} VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), actor.memberId, actor.deviceId, action, JSON.stringify(details), now);
}

/** Registra la auditoría solo si la sentencia anterior del mismo lote modificó algo. */
export function auditIfChanged(db: D1Database, actor: AuditActor, action: string, details: object, now: number) {
  return db.prepare(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
    .bind(crypto.randomUUID(), actor.memberId, actor.deviceId, action, JSON.stringify(details), now);
}
