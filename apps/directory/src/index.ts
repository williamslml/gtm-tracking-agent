/**
 * Directorio de GTM Tracking Agent: dice en qué espacios (Workers de cada cliente) está una cuenta.
 *
 * Solo guarda `lookup = base64url(HMAC-SHA256(DIRECTORY_PEPPER, correo + "\n" + dirKey))`,
 * el origen y el nombre del espacio. Nunca guarda el correo ni `dirKey`, y la respuesta
 * de búsqueda tiene siempre la misma forma, haya o no espacios.
 */
import { Hono, type Context } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { normalizeEmail } from './shared/email-rules.js';

export type Bindings = {
  DB: D1Database;
  /** Secreto del servidor (≥ 32 caracteres). Sin él, el servicio responde 503. */
  DIRECTORY_PEPPER?: string;
};

type Env = { Bindings: Bindings };

type ErrorStatus = 400 | 413 | 429 | 503;

/** Error previsto: su código es seguro para devolver al cliente. */
class ServiceError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: ErrorStatus = 400,
    public readonly retryAfterSeconds?: number,
  ) {
    super(code);
    this.name = 'ServiceError';
  }
}

export const LIMITS = {
  bodyBytes: 2048,
  name: 80,
  origin: 200,
  requestsPerMinute: 30,
  pepperMinLength: 32,
} as const;

const DIR_KEY = /^[A-Za-z0-9_-]{43}$/;
// Caracteres de control (incluye saltos de línea y tabulaciones).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pepperOf(context: Context<Env>): string {
  const pepper = context.env.DIRECTORY_PEPPER;
  if (typeof pepper !== 'string' || pepper.length < LIMITS.pepperMinLength) throw new ServiceError('not_configured', 503);
  return pepper;
}

async function lookupKey(pepper: string, email: string, dirKey: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${email}\n${dirKey}`));
  return base64Url(new Uint8Array(mac));
}

/** Identifica la IP sin guardarla: `HMAC(DIRECTORY_PEPPER, "lookup-ip:" + IP)`. */
async function ipHashOf(context: Context<Env>, pepper: string): Promise<string> {
  const ip = (context.req.header('CF-Connecting-IP') ?? 'unknown').slice(0, 64);
  return lookupKey(pepper, 'lookup-ip:' + ip, '');
}

/** Cuenta la solicitud para la IP y corta en 30 por minuto. Limpia minutos viejos de vez en cuando. */
async function enforceRateLimit(context: Context<Env>, ip: string): Promise<void> {
  const minute = Math.floor(Date.now() / 60_000);
  const row = await context.env.DB.prepare(
    `INSERT INTO attempts (ip, minute, n) VALUES (?, ?, 1)
     ON CONFLICT (ip, minute) DO UPDATE SET n = n + 1
     RETURNING n`,
  ).bind(ip, minute).first<{ n: number }>();
  const count = Number(row?.n ?? 1);
  // Primera solicitud de esta IP en el minuto: buen momento para borrar contadores viejos.
  if (count === 1) await context.env.DB.prepare('DELETE FROM attempts WHERE minute < ?').bind(minute - 1).run();
  if (count > LIMITS.requestsPerMinute) {
    throw new ServiceError('try_later', 429, 60 - Math.floor((Date.now() / 1000) % 60));
  }
}

async function readJson(context: Context<Env>): Promise<Record<string, unknown>> {
  if (Number(context.req.header('content-length') ?? 0) > LIMITS.bodyBytes) throw new ServiceError('payload_too_large', 413);
  const reader = context.req.raw.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMITS.bodyBytes) {
        void reader.cancel().catch(() => undefined);
        throw new ServiceError('payload_too_large', 413);
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Se informa abajo con el mismo código.
  }
  throw new ServiceError('invalid_request', 400);
}

/** Misma normalización que el espacio, el escritorio y la interfaz (`shared/email-rules.js`). */
function parseEmail(value: unknown): string {
  const email = normalizeEmail(value);
  if (!email) throw new ServiceError('invalid_email', 400);
  return email;
}

function parseDirKey(value: unknown): string {
  if (typeof value !== 'string' || !DIR_KEY.test(value)) throw new ServiceError('invalid_key', 400);
  return value;
}

/** Solo `https://host[:puerto]`, sin ruta, consulta, fragmento ni credenciales. Devuelve el origen normalizado. */
function parseOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMITS.origin) throw new ServiceError('invalid_origin', 400);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ServiceError('invalid_origin', 400);
  }
  const bare = value.endsWith('/') ? value.slice(0, -1) : value;
  if (
    url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || bare !== url.origin
  ) {
    throw new ServiceError('invalid_origin', 400);
  }
  return url.origin;
}

function parseName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > LIMITS.name || CONTROL.test(name)) throw new ServiceError('invalid_name', 400);
  return name;
}

/** Orden común de todas las rutas: configuración → límite por IP → cuerpo → clave de búsqueda. */
async function prepare(context: Context<Env>) {
  const pepper = pepperOf(context);
  const ipHash = await ipHashOf(context, pepper);
  await enforceRateLimit(context, ipHash);
  const body = await readJson(context);
  const email = parseEmail(body.email);
  const dirKey = parseDirKey(body.dirKey);
  return { body, pepper, email, ipHash, lookup: await lookupKey(pepper, email, dirKey) };
}

/**
 * Freno de búsquedas: la clave del directorio sale de la contraseña, así que una
 * búsqueda vacía equivale a una contraseña incorrecta. Vale igual para correos que
 * no existen, para no delatar cuáles tienen cuenta.
 *
 * - Por correo e IP: desde el 5.º fallo seguido, esa IP espera 30 s, 60 s, 120 s…
 *   (tope 64 min). Quien prueba desde otra red no deja fuera a la persona.
 * - Por correo desde cualquier IP: desde el 20.º fallo, 60 s, 120 s… y nunca más de 15 min.
 */
const LOCK_AFTER = 5;
const LOCK_BASE_SECONDS = 30;
const LOCK_MAX_SECONDS = 64 * 60;
export const EMAIL_LOCK_AFTER = 20;
const EMAIL_LOCK_BASE_SECONDS = 60;
export const EMAIL_LOCK_MAX_SECONDS = 15 * 60;
const RETENTION_SECONDS = 24 * 60 * 60;

type Throttle = { emailHash: string; ipHash: string };

async function emailHash(pepper: string, email: string): Promise<string> {
  return lookupKey(pepper, 'lookup-email:' + email, '');
}

async function assertNotLocked(db: D1Database, throttle: Throttle): Promise<void> {
  const row = await db.prepare(`SELECT max(
      coalesce((SELECT locked_until FROM lookup_ip_failures WHERE email_hash = ? AND ip_hash = ?), 0),
      coalesce((SELECT locked_until FROM lookup_failures WHERE email_hash = ?), 0)) AS lockedUntil`)
    .bind(throttle.emailHash, throttle.ipHash, throttle.emailHash).first<{ lockedUntil: number }>();
  const wait = Number(row?.lockedUntil ?? 0) - nowSeconds();
  if (wait > 0) throw new ServiceError('try_later', 429, wait);
}

const lockFor = (failed: number, after: number, base: number, max: number) =>
  failed >= after ? Math.min(base * 2 ** Math.min(failed - after, 20), max) : 0;

async function recordLookup(db: D1Database, throttle: Throttle, found: boolean): Promise<void> {
  const now = nowSeconds();
  if (found) {
    // El acierto limpia esta IP y el tope del correo; otras IP bloqueadas siguen así.
    await db.batch([
      db.prepare('DELETE FROM lookup_ip_failures WHERE email_hash = ? AND ip_hash = ?').bind(throttle.emailHash, throttle.ipHash),
      db.prepare('DELETE FROM lookup_failures WHERE email_hash = ?').bind(throttle.emailHash),
    ]);
    return;
  }
  const pair = await db.prepare(
    `INSERT INTO lookup_ip_failures (email_hash, ip_hash, failed, locked_until, updated_at) VALUES (?, ?, 1, 0, ?)
     ON CONFLICT (email_hash, ip_hash) DO UPDATE SET failed = failed + 1, updated_at = excluded.updated_at
     RETURNING failed`,
  ).bind(throttle.emailHash, throttle.ipHash, now).first<{ failed: number }>();
  const total = await db.prepare(
    `INSERT INTO lookup_failures (email_hash, failed, locked_until, updated_at) VALUES (?, 1, 0, ?)
     ON CONFLICT (email_hash) DO UPDATE SET failed = failed + 1, updated_at = excluded.updated_at
     RETURNING failed`,
  ).bind(throttle.emailHash, now).first<{ failed: number }>();
  const pairFailed = Number(pair?.failed ?? 1);
  const totalFailed = Number(total?.failed ?? 1);
  const pairWait = lockFor(pairFailed, LOCK_AFTER, LOCK_BASE_SECONDS, LOCK_MAX_SECONDS);
  const totalWait = lockFor(totalFailed, EMAIL_LOCK_AFTER, EMAIL_LOCK_BASE_SECONDS, EMAIL_LOCK_MAX_SECONDS);
  const updates: D1PreparedStatement[] = [];
  if (pairWait) {
    updates.push(db.prepare('UPDATE lookup_ip_failures SET locked_until = ? WHERE email_hash = ? AND ip_hash = ?')
      .bind(now + pairWait, throttle.emailHash, throttle.ipHash));
  }
  if (totalWait) {
    updates.push(db.prepare('UPDATE lookup_failures SET locked_until = ? WHERE email_hash = ?').bind(now + totalWait, throttle.emailHash));
  }
  // Limpieza ocasional de filas viejas sin bloqueo activo.
  if (pairFailed === 1) {
    updates.push(
      db.prepare('DELETE FROM lookup_ip_failures WHERE rowid IN (SELECT rowid FROM lookup_ip_failures WHERE updated_at < ? AND locked_until < ? LIMIT 100)')
        .bind(now - RETENTION_SECONDS, now),
      db.prepare('DELETE FROM lookup_failures WHERE rowid IN (SELECT rowid FROM lookup_failures WHERE updated_at < ? AND locked_until < ? LIMIT 100)')
        .bind(now - RETENTION_SECONDS, now),
    );
  }
  if (updates.length) await db.batch(updates);
}

// Sin CORS: solo el proceso principal de la aplicación de escritorio llama al directorio.
const app = new Hono<Env>();

app.use('*', secureHeaders());
app.use('*', async (context, next) => {
  await next();
  context.header('Cache-Control', 'no-store');
});

app.get('/health', (context) => context.json({ service: 'gtm-agent-directory', status: 'ok' }));

app.post('/v1/lookup', async (context) => {
  const { lookup, pepper, email, ipHash } = await prepare(context);
  const throttle = { emailHash: await emailHash(pepper, email), ipHash };
  await assertNotLocked(context.env.DB, throttle);
  const { results } = await context.env.DB.prepare('SELECT origin, name FROM entries WHERE lookup = ? ORDER BY name, origin')
    .bind(lookup).all<{ origin: string; name: string }>();
  await recordLookup(context.env.DB, throttle, results.length > 0);
  return context.json({ spaces: results.map(({ origin, name }) => ({ origin, name })) }, 200);
});

app.post('/v1/register', async (context) => {
  const { body, lookup } = await prepare(context);
  const origin = parseOrigin(body.origin);
  const name = parseName(body.name);
  await context.env.DB.prepare(
    `INSERT INTO entries (lookup, origin, name, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (lookup, origin) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
  ).bind(lookup, origin, name, nowSeconds()).run();
  // No limpia el freno por correo: registrar no exige conocer la contraseña (sirve
  // cualquier clave inventada), así que limpiarlo aquí permitiría probar contraseñas
  // sin límite intercalando registros. Solo una búsqueda con resultado lo limpia.
  return context.body(null, 204);
});

app.post('/v1/unregister', async (context) => {
  const { body, lookup } = await prepare(context);
  const origin = parseOrigin(body.origin);
  await context.env.DB.prepare('DELETE FROM entries WHERE lookup = ? AND origin = ?').bind(lookup, origin).run();
  return context.body(null, 204);
});

app.notFound((context) => context.json({ error: 'not_found' }, 404));
app.onError((error, context) => {
  if (error instanceof ServiceError) {
    if (error.retryAfterSeconds !== undefined) {
      context.header('Retry-After', String(error.retryAfterSeconds));
      return context.json({ error: error.code, retryAfterSeconds: error.retryAfterSeconds }, error.status);
    }
    return context.json({ error: error.code }, error.status);
  }
  // Nunca registrar cuerpos, correos, claves ni el secreto.
  console.error('Unhandled directory error', error.name);
  return context.json({ error: 'internal_error' }, 500);
});

export default app;
