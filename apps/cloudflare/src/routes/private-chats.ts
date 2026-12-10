import { Hono, type Context } from 'hono';
import { ACTIVE_CALLER_SQL } from '../auth/middleware.js';
import type { Env } from '../env.js';
import { auditIfChanged, jsonBody, nowSeconds, ServiceError } from '../http.js';

/**
 * Historial de chat privado de quien llama, cifrado en su escritorio. Cada ruta
 * usa solo el integrante del dispositivo que firma: nunca acepta un integrante
 * del cliente, así que nadie (tampoco quien organiza) lee filas ajenas.
 */
export const privateChatRoutes = new Hono<Env>();

/** Máximo del texto cifrado de una conversación, antes de pasarlo a base64url. */
export const MAX_CHAT_CIPHERTEXT_BYTES = 512 * 1024;
const MAX_CHAT_CIPHERTEXT_CHARACTERS = Math.ceil((MAX_CHAT_CIPHERTEXT_BYTES * 4) / 3);
/** Cuerpo máximo de `PUT /v1/me/chats/:id` (texto cifrado más el resto del JSON). */
export const MAX_CHAT_BODY_BYTES = MAX_CHAT_CIPHERTEXT_CHARACTERS + 1024;
const PAGE_SIZE = 50;
const MAX_PAGE_CHARACTERS = 3 * 1024 * 1024;
/** Margen para relojes adelantados: una marca más lejana ganaría para siempre. */
const MAX_CLOCK_AHEAD_MS = 24 * 60 * 60 * 1000;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function conversationIdOf(context: Context<Env>): string {
  const id = context.req.param('id') ?? '';
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw new ServiceError('invalid_conversation', 400);
  return id;
}

function updatedAtOf(value: unknown): number {
  const number = typeof value === 'string' && /^[0-9]{1,16}$/.test(value) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0 || number > Date.now() + MAX_CLOCK_AHEAD_MS) {
    throw new ServiceError('invalid_request', 400);
  }
  return number;
}

/** Siguiente cursor del integrante: estrictamente creciente aunque coincidan los milisegundos. */
const NEXT_SYNCED_AT = `max(?, (SELECT COALESCE(MAX(synced_at), 0) + 1 FROM private_chats WHERE member_id = ?))`;

privateChatRoutes.get('/v1/me/chat-key', async (context) => {
  const row = await context.env.DB.prepare('SELECT wrapped_key AS wrappedKey, updated_at AS updatedAt FROM member_keys WHERE member_id = ?')
    .bind(context.get('caller').memberId).first<{ wrappedKey: string; updatedAt: number }>();
  return context.json(row ?? { wrappedKey: null });
});

/**
 * `create` solo guarda si todavía no hay clave (dos equipos que estrenan a la vez
 * no se pisan: el segundo recibe `409 key_exists` y descarga la del primero).
 * `replace` la cambia; con `discardChats` además borra el historial cifrado con la anterior.
 */
privateChatRoutes.put('/v1/me/chat-key', async (context) => {
  const body = jsonBody(context);
  const wrappedKey = body.wrappedKey;
  if (typeof wrappedKey !== 'string' || wrappedKey.length < 40 || wrappedKey.length > 256 || !BASE64URL.test(wrappedKey)) {
    throw new ServiceError('invalid_request', 400);
  }
  const mode = body.mode;
  if (mode !== 'create' && mode !== 'replace') throw new ServiceError('invalid_request', 400);
  if (body.discardChats !== undefined && typeof body.discardChats !== 'boolean') throw new ServiceError('invalid_request', 400);
  const discardChats = mode === 'replace' && body.discardChats === true;

  const db = context.env.DB;
  const caller = context.get('caller');
  const now = nowSeconds();
  const conflict = mode === 'create' ? 'DO NOTHING' : 'DO UPDATE SET wrapped_key = excluded.wrapped_key, updated_at = excluded.updated_at';
  const statements = [
    db.prepare(`INSERT INTO member_keys (member_id, wrapped_key, updated_at) SELECT ?, ?, ? WHERE ${ACTIVE_CALLER_SQL}
      ON CONFLICT(member_id) ${conflict}`)
      .bind(caller.memberId, wrappedKey, now, caller.memberId, caller.deviceId),
    // Sin detalles: la auditoría del espacio la ve quien organiza.
    auditIfChanged(db, caller, mode === 'create' ? 'member.chat_key_created' : 'member.chat_key_replaced', {}, now),
  ];
  if (discardChats) {
    statements.push(db.prepare(`DELETE FROM private_chats WHERE member_id = ? AND ${ACTIVE_CALLER_SQL}`)
      .bind(caller.memberId, caller.memberId, caller.deviceId));
  }
  const results = await db.batch(statements);
  if (!results[0]?.meta.changes) {
    if (mode === 'create') throw new ServiceError('key_exists', 409);
    throw new ServiceError('access_revoked', 403);
  }
  return context.json({ updatedAt: now });
});

type ChatRow = { id: string; ciphertext: string; updatedAt: number; deleted: number; syncedAt: number };

privateChatRoutes.get('/v1/me/chats', async (context) => {
  const since = context.req.query('since') ?? '0';
  if (!/^(0|[1-9][0-9]{0,15})$/.test(since)) throw new ServiceError('invalid_cursor', 400);
  const rows = await context.env.DB.prepare(`SELECT conversation_id AS id, ciphertext, updated_at AS updatedAt, deleted,
      synced_at AS syncedAt
    FROM private_chats WHERE member_id = ? AND synced_at > ? ORDER BY synced_at LIMIT ${PAGE_SIZE + 1}`)
    .bind(context.get('caller').memberId, Number(since)).all<ChatRow>();
  const results = rows.results ?? [];
  // También se limita por tamaño: el escritorio acepta respuestas de hasta 8 MiB.
  const page: ChatRow[] = [];
  let size = 0;
  for (const row of results.slice(0, PAGE_SIZE)) {
    size += row.ciphertext.length;
    if (page.length && size > MAX_PAGE_CHARACTERS) break;
    page.push(row);
  }
  const last = page[page.length - 1];
  return context.json({
    chats: page.map((row) => ({
      id: row.id, updatedAt: row.updatedAt, deleted: row.deleted === 1, ciphertext: row.deleted === 1 ? null : row.ciphertext,
    })),
    next: last ? String(last.syncedAt) : since,
    hasMore: results.length > page.length,
  });
});

/** Responde con la versión que quedó guardada: `applied: false` si ya había una más nueva. */
async function current(context: Context<Env>, conversationId: string) {
  const row = await context.env.DB.prepare(`SELECT updated_at AS updatedAt, deleted FROM private_chats
    WHERE member_id = ? AND conversation_id = ?`).bind(context.get('caller').memberId, conversationId)
    .first<{ updatedAt: number; deleted: number }>();
  if (!row) throw new ServiceError('access_revoked', 403);
  return context.json({ applied: false, updatedAt: row.updatedAt, deleted: row.deleted === 1 });
}

privateChatRoutes.put('/v1/me/chats/:id', async (context) => {
  const conversationId = conversationIdOf(context);
  const body = jsonBody(context);
  const updatedAt = updatedAtOf(body.updatedAt);
  const ciphertext = body.ciphertext;
  if (typeof ciphertext !== 'string' || ciphertext.length < 40 || !BASE64URL.test(ciphertext)) {
    throw new ServiceError('invalid_request', 400);
  }
  if (ciphertext.length > MAX_CHAT_CIPHERTEXT_CHARACTERS) throw new ServiceError('request_too_large', 413);

  const db = context.env.DB;
  const caller = context.get('caller');
  // Gana la marca más nueva; una eliminación posterior no se revive con una copia vieja.
  const result = await db.prepare(`INSERT INTO private_chats (member_id, conversation_id, ciphertext, updated_at, deleted, synced_at)
      SELECT ?, ?, ?, ?, 0, ${NEXT_SYNCED_AT} WHERE ${ACTIVE_CALLER_SQL}
      ON CONFLICT(member_id, conversation_id) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at,
        deleted = 0, synced_at = excluded.synced_at
      WHERE excluded.updated_at > private_chats.updated_at`)
    .bind(caller.memberId, conversationId, ciphertext, updatedAt, Date.now(), caller.memberId, caller.memberId, caller.deviceId)
    .run();
  if (!result.meta.changes) return current(context, conversationId);
  return context.json({ applied: true, updatedAt, deleted: false });
});

privateChatRoutes.delete('/v1/me/chats/:id', async (context) => {
  const conversationId = conversationIdOf(context);
  const updatedAt = updatedAtOf(context.req.query('updatedAt'));
  const db = context.env.DB;
  const caller = context.get('caller');
  // La eliminación queda como marca (sin contenido) y gana los empates.
  const result = await db.prepare(`INSERT INTO private_chats (member_id, conversation_id, ciphertext, updated_at, deleted, synced_at)
      SELECT ?, ?, '', ?, 1, ${NEXT_SYNCED_AT} WHERE ${ACTIVE_CALLER_SQL}
      ON CONFLICT(member_id, conversation_id) DO UPDATE SET ciphertext = '', updated_at = excluded.updated_at, deleted = 1,
        synced_at = excluded.synced_at
      WHERE excluded.updated_at >= private_chats.updated_at AND private_chats.deleted = 0
        OR excluded.updated_at > private_chats.updated_at`)
    .bind(caller.memberId, conversationId, updatedAt, Date.now(), caller.memberId, caller.memberId, caller.deviceId)
    .run();
  if (!result.meta.changes) return current(context, conversationId);
  return context.json({ applied: true, updatedAt, deleted: true });
});
