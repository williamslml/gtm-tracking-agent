import type { MiddlewareHandler } from 'hono';
import type { Caller, Env, Role, VerifiedProof } from '../env.js';
import { nowSeconds, readLimitedBytes, ServiceError } from '../http.js';
import { MAX_CHAT_BODY_BYTES } from '../routes/private-chats.js';
import { verifyRequestProof } from './proof.js';

const MAX_BODY_BYTES = 272 * 1024;

/** Solo guardar una conversación cifrada admite un cuerpo mayor. */
function maxBodyFor(method: string, path: string): number {
  return method === 'PUT' && path.startsWith('/v1/me/chats/') ? MAX_CHAT_BODY_BYTES : MAX_BODY_BYTES;
}

/**
 * Rutas donde el dispositivo todavía no está registrado: se autorizan con un
 * secreto de alta, una invitación, la clave de la cuenta o un enlace de
 * restablecimiento. Igual van firmadas y protegidas contra repeticiones.
 */
const ENROLLMENT_PATHS = new Set(['/v1/bootstrap', '/v1/invitations/accept', '/v1/auth/login', '/v1/auth/reset']);

/** Toda solicitud a `/v1/*` va firmada, incluidas las de alta. */
export const requireProof: MiddlewareHandler<Env> = async (context, next) => {
  const body = await readLimitedBytes(context.req.raw, maxBodyFor(context.req.method, context.req.path));
  if (!body) throw new ServiceError('request_too_large', 413);
  context.set('body', body);
  context.set('proof', await verifyRequestProof({
    proof: context.req.header('x-gtm-agent-proof') ?? '',
    url: context.req.url,
    method: context.req.method,
    body,
  }));
  await next();
};

/** Anota la prueba usada. La clave primaria rechaza la segunda aparición. */
export function replayStatement(db: D1Database, proof: VerifiedProof) {
  return db.prepare('INSERT INTO proof_replays (device_id, proof_id, expires_at) VALUES (?, ?, ?)')
    .bind(proof.deviceId, proof.proofId, proof.retainUntil);
}

function pruneReplaysStatement(db: D1Database, now: number) {
  return db.prepare(`DELETE FROM proof_replays WHERE rowid IN
    (SELECT rowid FROM proof_replays WHERE expires_at < ? LIMIT 100)`).bind(now);
}

export async function consumeProof(db: D1Database, proof: VerifiedProof): Promise<void> {
  await batchWithReplay(db, [pruneReplaysStatement(db, nowSeconds()), replayStatement(db, proof)]);
}

/**
 * Ejecuta un lote que incluye `replayStatement`. Si la misma solicitud llega dos
 * veces a la vez, la segunda choca con la clave primaria de `proof_replays`: se
 * responde como repetición y no como error interno.
 */
export async function batchWithReplay(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    return await db.batch(statements);
  } catch (error) {
    if (error instanceof Error && /unique|constraint/i.test(error.message)) throw new ServiceError('replayed_request', 401);
    throw error;
  }
}

type DeviceRow = {
  memberId: string;
  role: Role;
  canPublish: number;
  email: string;
  displayName: string | null;
  status: 'active' | 'revoked';
  revokedAt: number | null;
};

export function findDevice(db: D1Database, deviceId: string) {
  return db.prepare(`SELECT m.id AS memberId, m.role, m.can_publish AS canPublish, m.email, m.display_name AS displayName,
      m.status, d.revoked_at AS revokedAt
    FROM devices d JOIN members m ON m.id = d.member_id WHERE d.id = ?`).bind(deviceId).first<DeviceRow>();
}

/** Exige un dispositivo registrado y un integrante activo, y consume la prueba. */
export const requireMember: MiddlewareHandler<Env> = async (context, next) => {
  if (context.req.method === 'POST' && ENROLLMENT_PATHS.has(context.req.path)) return next();
  const proof = context.get('proof');
  const row = await findDevice(context.env.DB, proof.deviceId);
  if (!row) throw new ServiceError('unauthorized', 401);
  // La firma ya demostró que quien pregunta es ese dispositivo.
  if (row.revokedAt !== null || row.status !== 'active') throw new ServiceError('access_revoked', 403);
  await consumeProof(context.env.DB, proof);
  const caller: Caller = {
    memberId: row.memberId,
    deviceId: proof.deviceId,
    role: row.role,
    canPublish: row.role === 'owner' || row.canPublish === 1,
    email: row.email,
    displayName: row.displayName,
  };
  context.set('caller', caller);
  await next();
};

/**
 * Condición para repetir dentro de la transacción que escribe, de modo que una
 * revocación simultánea no deje pasar el cambio. Parámetros: memberId, deviceId.
 */
export const ACTIVE_CALLER_SQL = `EXISTS (SELECT 1 FROM devices d JOIN members m ON m.id = d.member_id
  WHERE m.id = ? AND d.id = ? AND d.revoked_at IS NULL AND m.status = 'active')`;
