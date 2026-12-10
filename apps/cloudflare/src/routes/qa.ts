import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { ACTIVE_CALLER_SQL } from '../auth/middleware.js';
import type { Env } from '../env.js';
import { auditStatement, base64Url, jsonBody, nowSeconds, readLimitedBytes, ServiceError, tryLater } from '../http.js';

/**
 * Enlaces de QA manual (`?tracker_qa=`) y selección visual (`?tracker_pick=`) en escritorio (docs/ARCHITECTURE.md
 * 7.9 y 7.10, docs/SECURITY.md §30).
 *
 * El backend local de cada persona corre en `127.0.0.1`: un sitio público no puede preguntarle nada. Por eso firma
 * los enlaces con una clave Ed25519 propia del equipo y registra la pública aquí (`PUT /v1/qa/keys`, firmado por el
 * dispositivo como todo `/v1/*`). El Worker del espacio, que ya sirve el SDK, verifica en público y guarda la
 * selección del panel hasta que el backend la lee:
 *
 * - `POST /qa/verify`: `{ valid }` para el SDK. Nunca responde 4xx por una firma inválida.
 * - `POST /qa/picks/:id`: la selección del panel; solo cuenta el primer envío.
 * - `GET /qa/picks/:id`: la lee el backend, firmando con la misma clave que creó el enlace.
 *
 * Una clave solo vale mientras la persona y el dispositivo que la registró sigan activos en el espacio.
 */
export const qaKeyRoutes = new Hono<Env>();
export const qaPublicRoutes = new Hono<Env>();

/** Claves por persona: un equipo nuevo desplaza a la más antigua. */
export const MAX_QA_KEYS_PER_MEMBER = 10;
export const MAX_VERIFY_BODY_BYTES = 128 * 1024;
export const MAX_PICK_BODY_BYTES = 3 * 1024 * 1024;
export const MAX_PICK_RESULT_CHARS = 64 * 1024;
/** D1 admite valores de hasta 2 MB: una captura mayor se descarta y la selección se guarda sin ella. */
export const MAX_PICK_SCREENSHOT_CHARS = 1_900_000;
/** Margen para que el backend lea una selección enviada justo antes de vencer el enlace. */
export const PICK_RETENTION_SECONDS = 10 * 60;
export const POLL_SKEW_MS = 5 * 60 * 1000;
export const QA_KEY_HEADER = 'x-gtm-agent-qa-key';
export const QA_TIMESTAMP_HEADER = 'x-gtm-agent-qa-timestamp';
export const QA_SIGNATURE_HEADER = 'x-gtm-agent-qa-signature';

const KEY_ID = /^[A-Za-z0-9_-]{22}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const PICK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LIMITS = { verify: 60, submit: 20, poll: 120 } as const;

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Mismo identificador que calcula el backend (`browser/qa-signing-key.ts`). */
export async function qaKeyIdFor(rawPublicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', rawPublicKey)).subarray(0, 16));
}

/**
 * JSON estable, idéntico al del backend (`browser/qa-links.ts`): claves ordenadas en profundidad y sin `undefined`.
 * La firma cubre este texto, no el orden en que el SDK volvió a serializar el objeto.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`).join(',')}}`;
}

/** Clave pública registrada y vigente: la persona sigue en el espacio y el dispositivo no se retiró. */
async function activePublicKey(db: D1Database, keyId: unknown): Promise<string | null> {
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return null;
  const row = await db.prepare(`SELECT k.public_key AS publicKey FROM gtm_agent_qa_keys k
      JOIN members m ON m.id = k.member_id JOIN devices d ON d.id = k.device_id
    WHERE k.key_id = ? AND m.status = 'active' AND d.revoked_at IS NULL AND d.member_id = k.member_id`)
    .bind(keyId).first<{ publicKey: string }>().catch(() => null);
  return row?.publicKey ?? null;
}

/** `true` solo si la firma Ed25519 de `message` es de la clave vigente `keyId`. Nunca lanza. */
async function verifyWithKey(db: D1Database, keyId: unknown, message: string, signature: unknown): Promise<boolean> {
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return false;
  const publicKey = await activePublicKey(db, keyId);
  if (!publicKey) return false;
  try {
    const key = await crypto.subtle.importKey('raw', fromBase64Url(publicKey), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromBase64Url(signature), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

type LinkCheck = { ok: true; payload: Record<string, unknown>; keyId: string } | { ok: false; reason: 'invalid' | 'expired' };

/** Firma del enlace y vencimiento (`exp`, epoch en milisegundos, dentro de lo firmado). */
async function checkLink(db: D1Database, body: Record<string, unknown>): Promise<LinkCheck> {
  const { payload, signature, keyId } = body;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reason: 'invalid' };
  const candidate = payload as Record<string, unknown>;
  if (!(await verifyWithKey(db, keyId, canonicalize(candidate), signature))) return { ok: false, reason: 'invalid' };
  if (typeof candidate.exp !== 'number' || !Number.isFinite(candidate.exp)) return { ok: false, reason: 'invalid' };
  if (candidate.exp < Date.now()) return { ok: false, reason: 'expired' };
  return { ok: true, payload: candidate, keyId: keyId as string };
}

/**
 * Tope por IP y minuto, en los mismos contadores que el inicio de sesión (`login_attempts`), con otra etiqueta y
 * guardando `HMAC(etiqueta + IP)`, nunca la IP. Sin `PASSWORD_PEPPER` no se cuenta: no hay con qué ocultar la IP.
 */
async function limitByIp(context: Context<Env>, label: keyof typeof LIMITS): Promise<void> {
  const pepper = context.env.PASSWORD_PEPPER;
  if (!pepper) return;
  const encoder = new TextEncoder();
  const ip = (context.req.header('cf-connecting-ip') ?? 'unknown').slice(0, 64);
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const ipHash = base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', hmac, encoder.encode(`qa-${label}-ip:${ip}`))));
  const now = nowSeconds();
  const minute = Math.floor(now / 60);
  const db = context.env.DB;
  await db.prepare(`DELETE FROM login_attempts WHERE rowid IN
    (SELECT rowid FROM login_attempts WHERE minute < ? LIMIT 100)`).bind(minute - 1).run();
  const row = await db.prepare(`INSERT INTO login_attempts (ip, minute, n) VALUES (?, ?, 1)
    ON CONFLICT(ip, minute) DO UPDATE SET n = n + 1 RETURNING n`).bind(ipHash, minute).first<{ n: number }>();
  if ((row?.n ?? 0) > LIMITS[label]) throw tryLater((minute + 1) * 60 - now);
}

async function readJson(context: Context<Env>, maximumBytes: number): Promise<Record<string, unknown>> {
  const bytes = await readLimitedBytes(context.req.raw, maximumBytes);
  if (!bytes) throw new ServiceError('request_too_large', 413);
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Se informa abajo con el mismo código.
  }
  throw new ServiceError('invalid_request', 400);
}

const isMissingTable = (error: unknown) => error instanceof Error && /no such table/i.test(error.message);

/** Registra o renueva la clave pública de QA del equipo que llama. */
qaKeyRoutes.put('/v1/qa/keys', async (context) => {
  const caller = context.get('caller');
  const { keyId, publicKey } = jsonBody(context);
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId) || typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) {
    throw new ServiceError('invalid_qa_key', 400);
  }
  const raw = fromBase64Url(publicKey);
  if (raw.length !== 32 || (await qaKeyIdFor(raw)) !== keyId) throw new ServiceError('invalid_qa_key', 400);
  try {
    await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
  } catch {
    throw new ServiceError('invalid_qa_key', 400);
  }

  const db = context.env.DB;
  const now = nowSeconds();
  let existing: { memberId: string } | null;
  try {
    existing = await db.prepare('SELECT member_id AS memberId FROM gtm_agent_qa_keys WHERE key_id = ?')
      .bind(keyId).first<{ memberId: string }>();
  } catch (error) {
    // Worker nuevo sobre el esquema anterior: la tabla llega con la migración 0010.
    if (isMissingTable(error)) throw new ServiceError('space_update_required', 409);
    throw error;
  }
  // La misma clave no puede quedar a nombre de dos personas.
  if (existing && existing.memberId !== caller.memberId) throw new ServiceError('qa_key_conflict', 409);

  const statements = [
    db.prepare(`INSERT INTO gtm_agent_qa_keys (key_id, member_id, device_id, public_key, created_at)
      SELECT ?, ?, ?, ?, ? WHERE ${ACTIVE_CALLER_SQL}
      ON CONFLICT(key_id) DO UPDATE SET device_id = excluded.device_id, created_at = excluded.created_at
        WHERE gtm_agent_qa_keys.member_id = excluded.member_id`)
      .bind(keyId, caller.memberId, caller.deviceId, publicKey, now, caller.memberId, caller.deviceId),
    db.prepare(`DELETE FROM gtm_agent_qa_keys WHERE member_id = ? AND key_id NOT IN
      (SELECT key_id FROM gtm_agent_qa_keys WHERE member_id = ? ORDER BY created_at DESC, key_id LIMIT ?)`)
      .bind(caller.memberId, caller.memberId, MAX_QA_KEYS_PER_MEMBER),
  ];
  if (!existing) statements.push(auditStatement(db, caller, 'qa_key.registered', { keyId }, now));
  const results = await db.batch(statements);
  if (!results[0]?.meta.changes) throw new ServiceError('access_revoked', 403);
  return context.json({ keyId, registeredAt: now });
});

// El SDK corre en el sitio de un cliente: estas rutas son públicas y admiten cualquier origen. No usan cookies ni
// sesión; la autorización es la firma del enlace (o, para leer una selección, la del backend que lo creó).
qaPublicRoutes.use('/qa/*', cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', QA_KEY_HEADER, QA_TIMESTAMP_HEADER, QA_SIGNATURE_HEADER],
  maxAge: 600,
}));

qaPublicRoutes.post('/qa/verify', async (context) => {
  await limitByIp(context, 'verify');
  const body = await readJson(context, MAX_VERIFY_BODY_BYTES);
  // Una firma inválida o un enlace vencido es una respuesta esperada: el SDK solo necesita saber si puede actuar.
  return context.json({ valid: (await checkLink(context.env.DB, body)).ok });
});

qaPublicRoutes.post('/qa/picks/:id', async (context) => {
  await limitByIp(context, 'submit');
  const id = context.req.param('id');
  if (!PICK_ID.test(id)) throw new ServiceError('pick_not_found', 404);
  const body = await readJson(context, MAX_PICK_BODY_BYTES);
  const link = await checkLink(context.env.DB, body);
  if (!link.ok) throw link.reason === 'expired' ? new ServiceError('pick_expired', 410) : new ServiceError('invalid_signature', 403);
  if (link.payload.id !== id) throw new ServiceError('invalid_signature', 403);

  const { result, screenshot } = body;
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new ServiceError('invalid_request', 400);
  const resultText = JSON.stringify(result);
  if (resultText.length > MAX_PICK_RESULT_CHARS) throw new ServiceError('result_too_large', 413);
  if (screenshot !== undefined && screenshot !== null && typeof screenshot !== 'string') throw new ServiceError('invalid_request', 400);
  const storedScreenshot = typeof screenshot === 'string' && screenshot.length > 0 && screenshot.length <= MAX_PICK_SCREENSHOT_CHARS
    ? screenshot : null;

  const db = context.env.DB;
  const now = nowSeconds();
  const expiresAt = Math.ceil((link.payload.exp as number) / 1000) + PICK_RETENTION_SECONDS;
  const results = await db.batch([
    db.prepare(`DELETE FROM gtm_agent_qa_picks WHERE rowid IN
      (SELECT rowid FROM gtm_agent_qa_picks WHERE expires_at < ? LIMIT 100)`).bind(now),
    // Solo el primer envío: dos pestañas o un doble clic no pueden reemplazar lo ya recibido.
    db.prepare(`INSERT INTO gtm_agent_qa_picks (id, key_id, status, result, screenshot, created_at, expires_at, fulfilled_at)
      VALUES (?, ?, 'fulfilled', ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, link.keyId, resultText, storedScreenshot, now, expiresAt, now),
  ]);
  if (!results[1]?.meta.changes) throw new ServiceError('pick_already_submitted', 409);
  return context.json({ recorded: true, screenshotDropped: typeof screenshot === 'string' && screenshot.length > 0 && storedScreenshot === null });
});

qaPublicRoutes.get('/qa/picks/:id', async (context) => {
  await limitByIp(context, 'poll');
  const id = context.req.param('id');
  const keyId = context.req.header(QA_KEY_HEADER);
  const timestamp = context.req.header(QA_TIMESTAMP_HEADER) ?? '';
  const signature = context.req.header(QA_SIGNATURE_HEADER);
  if (!PICK_ID.test(id) || !/^\d{1,16}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > POLL_SKEW_MS) {
    throw new ServiceError('invalid_signature', 401);
  }
  const db = context.env.DB;
  if (!(await verifyWithKey(db, keyId, `GET /qa/picks/${id}\n${timestamp}`, signature))) {
    throw new ServiceError('invalid_signature', 401);
  }
  // Una selección de otra clave se informa igual que una que todavía no llegó.
  const row = await db.prepare(`SELECT status, result, screenshot FROM gtm_agent_qa_picks
    WHERE id = ? AND key_id = ? AND expires_at >= ?`)
    .bind(id, keyId as string, nowSeconds()).first<{ status: 'pending' | 'fulfilled'; result: string | null; screenshot: string | null }>();
  if (!row || row.status !== 'fulfilled') return context.json({ status: 'pending', result: null, screenshot: null });
  return context.json({ status: 'fulfilled', result: row.result === null ? null : JSON.parse(row.result) as unknown, screenshot: row.screenshot });
});
