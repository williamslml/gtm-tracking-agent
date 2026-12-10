import type { Bindings } from '../env.js';
import { base64Url, nowSeconds, ServiceError, tryLater } from '../http.js';

/** Fallos seguidos de un correo desde una misma IP a partir de los cuales se bloquea esa IP. */
export const LOCK_AFTER_FAILURES = 5;
export const BASE_LOCK_SECONDS = 30;
/** Tope del crecimiento: 30 s × 2^7 ≈ 64 min. */
const MAX_LOCK_DOUBLINGS = 7;
/** Tope por correo desde cualquier IP: más alto y con un bloqueo corto, para que nadie deje fuera a otra persona por mucho tiempo. */
export const EMAIL_LOCK_AFTER_FAILURES = 20;
export const EMAIL_BASE_LOCK_SECONDS = 60;
export const EMAIL_MAX_LOCK_SECONDS = 15 * 60;
/** 60 s × 2^4 = 16 min, recortado a 15 min. */
const EMAIL_MAX_LOCK_DOUBLINGS = 4;
export const IP_ATTEMPTS_PER_MINUTE = 30;
export const PASSWORD_RESET_LIFETIME_SECONDS = 24 * 60 * 60;
/** Un contador sin fallos nuevos en un día se descarta. */
const FAILURE_RETENTION_SECONDS = 24 * 60 * 60;

/** Sin el secreto configurado, las cuentas no pueden funcionar. */
export function requirePepper(env: Bindings): string {
  const pepper = env.PASSWORD_PEPPER ?? '';
  if (pepper.length < 32) throw new ServiceError('auth_not_configured', 503);
  return pepper;
}

/** La clave del espacio es HMAC-SHA256 en base64url: 32 bytes, 43 caracteres. */
export function parseSpaceKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new ServiceError('invalid_key', 400);
  return value;
}

async function hmacBase64Url(pepper: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, encoder.encode(value))));
}

export const verifierFor = (pepper: string, key: string) => hmacBase64Url(pepper, key);

/** Identifica el contador de fallos de un correo ya normalizado sin guardar el correo. */
export const emailHashFor = (pepper: string, email: string) => hmacBase64Url(pepper, `login-email:${email}`);

/**
 * Crea o reemplaza la credencial y reinicia el bloqueo. Se arma con un SELECT
 * para condicionarla dentro del mismo lote. Parámetros: `(selectSql, ...params)`
 * donde el SELECT devuelve `member_id, verifier, updated_at`.
 */
export function upsertCredentialSql(selectSql: string): string {
  return `INSERT INTO member_credentials (member_id, verifier, updated_at)
    SELECT member_id, verifier, updated_at FROM (${selectSql}) WHERE member_id IS NOT NULL
    ON CONFLICT(member_id) DO UPDATE SET verifier = excluded.verifier, updated_at = excluded.updated_at`;
}

/**
 * Contadores de un intento: el del correo desde esta IP y el del correo desde
 * cualquier IP. Ninguno guarda el correo ni la IP en claro.
 */
export type LoginThrottle = { emailHash: string; ipHash: string };

export async function throttleFor(pepper: string, email: string, ipHash: string): Promise<LoginThrottle> {
  return { emailHash: await emailHashFor(pepper, email), ipHash };
}

/** Hasta cuándo está bloqueado el intento (por la IP o por el tope del correo); 0 si no lo está. */
export async function lockedUntil(db: D1Database, throttle: LoginThrottle): Promise<number> {
  const row = await db.prepare(`SELECT max(
      coalesce((SELECT locked_until FROM login_ip_failures WHERE email_hash = ? AND ip_hash = ?), 0),
      coalesce((SELECT locked_until FROM login_failures WHERE email_hash = ?), 0)) AS lockedUntil`)
    .bind(throttle.emailHash, throttle.ipHash, throttle.emailHash).first<{ lockedUntil: number }>();
  return row?.lockedUntil ?? 0;
}

/**
 * Suma el fallo (exista o no el correo). Desde el 5.º seguido desde la misma IP,
 * esa IP espera 30 s, 60 s, 120 s… (hasta 64 min). Desde el 20.º desde cualquier
 * IP, el correo espera 60 s, 120 s… (hasta 15 min).
 */
export async function recordFailure(db: D1Database, throttle: LoginThrottle, now: number): Promise<void> {
  const stale = now - FAILURE_RETENTION_SECONDS;
  await db.batch([
    db.prepare(`DELETE FROM login_ip_failures WHERE rowid IN
      (SELECT rowid FROM login_ip_failures WHERE updated_at < ? AND locked_until < ? LIMIT 100)`).bind(stale, now),
    db.prepare(`DELETE FROM login_failures WHERE rowid IN
      (SELECT rowid FROM login_failures WHERE updated_at < ? AND locked_until < ? LIMIT 100)`).bind(stale, now),
    db.prepare(`INSERT INTO login_ip_failures (email_hash, ip_hash, failed, locked_until, updated_at) VALUES (?, ?, 1, 0, ?)
      ON CONFLICT(email_hash, ip_hash) DO UPDATE SET failed = failed + 1,
        locked_until = CASE WHEN failed + 1 >= ${LOCK_AFTER_FAILURES}
          THEN excluded.updated_at + ${BASE_LOCK_SECONDS} * (1 << min(failed + 1 - ${LOCK_AFTER_FAILURES}, ${MAX_LOCK_DOUBLINGS}))
          ELSE locked_until END,
        updated_at = excluded.updated_at`).bind(throttle.emailHash, throttle.ipHash, now),
    db.prepare(`INSERT INTO login_failures (email_hash, failed, locked_until, updated_at) VALUES (?, 1, 0, ?)
      ON CONFLICT(email_hash) DO UPDATE SET failed = failed + 1,
        locked_until = CASE WHEN failed + 1 >= ${EMAIL_LOCK_AFTER_FAILURES}
          THEN excluded.updated_at + min(${EMAIL_MAX_LOCK_SECONDS},
            ${EMAIL_BASE_LOCK_SECONDS} * (1 << min(failed + 1 - ${EMAIL_LOCK_AFTER_FAILURES}, ${EMAIL_MAX_LOCK_DOUBLINGS})))
          ELSE locked_until END,
        updated_at = excluded.updated_at`).bind(throttle.emailHash, now),
  ]);
}

/**
 * Sentencias que borran los contadores del correo, condicionadas con `condition`
 * (y sus parámetros) dentro del mismo lote. Con `ipHash` solo se borra el de esa
 * IP; sin él, los de todas (contraseña nueva).
 */
export function clearFailuresStatements(db: D1Database, emailHash: string, ipHash: string | null, condition: string,
  ...params: Array<string | number>): D1PreparedStatement[] {
  return [
    ipHash === null
      ? db.prepare(`DELETE FROM login_ip_failures WHERE email_hash = ? AND ${condition}`).bind(emailHash, ...params)
      : db.prepare(`DELETE FROM login_ip_failures WHERE email_hash = ? AND ip_hash = ? AND ${condition}`).bind(emailHash, ipHash, ...params),
    db.prepare(`DELETE FROM login_failures WHERE email_hash = ? AND ${condition}`).bind(emailHash, ...params),
  ];
}

/**
 * Cuenta el intento de esta IP en el minuto actual y corta desde el 31.º. Guarda
 * HMAC("login-ip:" + IP), nunca la IP. Devuelve el identificador de la IP para el bloqueo por correo.
 */
export async function limitByIp(db: D1Database, request: Request, pepper: string): Promise<string> {
  const ip = (request.headers.get('cf-connecting-ip') ?? 'unknown').slice(0, 64);
  const ipHash = await hmacBase64Url(pepper, `login-ip:${ip}`);
  const now = nowSeconds();
  const minute = Math.floor(now / 60);
  await db.prepare(`DELETE FROM login_attempts WHERE rowid IN
    (SELECT rowid FROM login_attempts WHERE minute < ? LIMIT 100)`).bind(minute - 1).run();
  const row = await db.prepare(`INSERT INTO login_attempts (ip, minute, n) VALUES (?, ?, 1)
    ON CONFLICT(ip, minute) DO UPDATE SET n = n + 1 RETURNING n`).bind(ipHash, minute).first<{ n: number }>();
  if ((row?.n ?? 0) > IP_ATTEMPTS_PER_MINUTE) throw tryLater((minute + 1) * 60 - now);
  return ipHash;
}
