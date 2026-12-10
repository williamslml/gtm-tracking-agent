import { Hono } from 'hono';
import { clearFailuresStatements, emailHashFor, parseSpaceKey, requirePepper, upsertCredentialSql, verifierFor } from '../auth/credentials.js';
import { batchWithReplay, consumeProof, findDevice, replayStatement } from '../auth/middleware.js';
import { assertEmailAllowed } from '../email-policy.js';
import type { Env } from '../env.js';
import {
  assertEmailMatchesIfGiven, auditStatement, constantTimeEqual, jsonBody, normalizeEmail, nowSeconds, optionalName, ServiceError, sha256Hex,
} from '../http.js';

/** Registro de dispositivos: alta del organizador y aceptación de invitaciones. */
export const enrollmentRoutes = new Hono<Env>();

/** Cuánto se conservan los avisos de la cuenta. */
export const NOTICE_RETENTION_SECONDS = 90 * 24 * 60 * 60;

type NoticeKind = 'password_reset' | 'reinvited';

/** Aviso para la persona, condicionado con `condition` (y sus parámetros) dentro del mismo lote. */
export function noticeStatement(db: D1Database,
  notice: { memberId: string; kind: NoticeKind; actorMemberId: string; deviceId: string; now: number },
  condition: string, ...params: Array<string | number>) {
  return db.prepare(`INSERT INTO account_notices (id, member_id, kind, actor_member_id, device_id, created_at)
    SELECT ?, ?, ?, ?, ?, ? WHERE ${condition}`)
    .bind(crypto.randomUUID(), notice.memberId, notice.kind, notice.actorMemberId, notice.deviceId, notice.now, ...params);
}

/**
 * Avisos recientes de la persona: cuándo y quién cambió su contraseña de este
 * espacio. `thisDevice` indica que lo hizo el dispositivo que pregunta. El
 * escritorio recuerda cuáles ya mostró en cada equipo.
 */
async function noticesFor(db: D1Database, memberId: string, deviceId: string) {
  const oldest = nowSeconds() - NOTICE_RETENTION_SECONDS;
  await db.prepare(`DELETE FROM account_notices WHERE rowid IN
    (SELECT rowid FROM account_notices WHERE created_at <= ? LIMIT 100)`).bind(oldest).run();
  const rows = await db.prepare(`SELECT n.id, n.kind, n.created_at AS createdAt, n.device_id AS deviceId,
      a.email AS actorEmail, a.display_name AS actorName
    FROM account_notices n LEFT JOIN members a ON a.id = n.actor_member_id
    WHERE n.member_id = ? AND n.created_at > ? ORDER BY n.created_at DESC, n.id LIMIT 20`)
    .bind(memberId, oldest)
    .all<{ id: string; kind: NoticeKind; createdAt: number; deviceId: string; actorEmail: string | null; actorName: string | null }>();
  return (rows.results ?? []).map((row) => ({
    id: row.id,
    kind: row.kind,
    createdAt: row.createdAt,
    by: { email: row.actorEmail, displayName: row.actorName },
    thisDevice: row.deviceId === deviceId,
  }));
}

export async function describe(db: D1Database, deviceId: string) {
  const device = await findDevice(db, deviceId);
  const space = await db.prepare('SELECT name FROM space WHERE id = 1').first<{ name: string }>();
  if (!device || !space) throw new ServiceError('unauthorized', 401);
  return {
    spaceName: space.name,
    deviceId,
    member: {
      id: device.memberId,
      email: device.email,
      displayName: device.displayName,
      role: device.role,
      canPublish: device.role === 'owner' || device.canPublish === 1,
    },
    notices: await noticesFor(db, device.memberId, deviceId),
  };
}

export const isActive = (device: Awaited<ReturnType<typeof findDevice>>) =>
  !!device && device.revokedAt === null && device.status === 'active';

enrollmentRoutes.post('/v1/bootstrap', async (context) => {
  const db = context.env.DB;
  const proof = context.get('proof');
  const body = jsonBody(context);

  const configured = context.env.SETUP_SECRET ?? '';
  const provided = typeof body.setupSecret === 'string' ? body.setupSecret : '';
  if (configured.length < 32 || !constantTimeEqual(provided, configured)) throw new ServiceError('setup_not_authorized', 403);
  const pepper = requirePepper(context.env);

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) throw new ServiceError('invalid_space_name', 400);
  const email = normalizeEmail(body.email);
  assertEmailAllowed(email);
  const key = parseSpaceKey(body.key);

  if (await db.prepare('SELECT 1 FROM space WHERE id = 1').first()) {
    // Reintento del mismo dispositivo organizador tras perder la respuesta.
    const device = await findDevice(db, proof.deviceId);
    if (!isActive(device) || device!.role !== 'owner') throw new ServiceError('space_already_initialized', 409);
    await consumeProof(db, proof);
    return context.json(await describe(db, proof.deviceId));
  }

  const now = nowSeconds();
  const memberId = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare('INSERT INTO space (id, name, created_at) VALUES (1, ?, ?)').bind(name, now),
      db.prepare(`INSERT INTO members (id, email, display_name, role, can_publish, status, joined_at)
        VALUES (?, ?, ?, 'owner', 1, 'active', ?)`).bind(memberId, email, optionalName(body.displayName), now),
      db.prepare('INSERT INTO devices (id, member_id, created_at, authenticated_at) VALUES (?, ?, ?, ?)').bind(proof.deviceId, memberId, now, now),
      db.prepare(upsertCredentialSql('SELECT ? AS member_id, ? AS verifier, ? AS updated_at'))
        .bind(memberId, await verifierFor(pepper, key), now),
      replayStatement(db, proof),
      auditStatement(db, { memberId, deviceId: proof.deviceId }, 'space.created', { name }, now),
    ]);
  } catch (error) {
    if (error instanceof Error && /unique|constraint/i.test(error.message)) throw new ServiceError('space_already_initialized', 409);
    throw error;
  }
  return context.json(await describe(db, proof.deviceId), 201);
});

enrollmentRoutes.post('/v1/invitations/accept', async (context) => {
  const db = context.env.DB;
  const proof = context.get('proof');
  const body = jsonBody(context);
  const token = typeof body.token === 'string' ? body.token : '';
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new ServiceError('invalid_invitation', 400);
  const pepper = requirePepper(context.env);
  const key = parseSpaceKey(body.key);

  const invitation = await db.prepare(`SELECT id, email, expires_at AS expiresAt, accepted_at AS acceptedAt,
      accepted_device AS acceptedDevice, revoked_at AS revokedAt FROM invitations WHERE token_hash = ?`)
    .bind(await sha256Hex(token.toLowerCase())).first<{
      id: string; email: string; expiresAt: number; acceptedAt: number | null; acceptedDevice: string | null; revokedAt: number | null;
    }>();
  const device = await findDevice(db, proof.deviceId);
  const now = nowSeconds();
  const gone = () => new ServiceError('invitation_expired_or_used', 410);

  if (!invitation) throw gone();
  if (invitation.acceptedAt !== null) {
    // Solo el dispositivo que la usó puede volver a pedir la misma respuesta.
    if (invitation.acceptedDevice !== proof.deviceId || !isActive(device) || device!.email !== invitation.email) throw gone();
    await consumeProof(db, proof);
    return context.json(await describe(db, proof.deviceId));
  }
  if (invitation.revokedAt !== null || invitation.expiresAt <= now) throw gone();
  assertEmailMatchesIfGiven(body.email, invitation.email);
  if (isActive(device)) throw new ServiceError('device_already_registered', 409);

  // Condición común: este lote es el que consumió la invitación.
  const claimed = 'FROM invitations i WHERE i.id = ? AND i.accepted_device = ? AND i.accepted_at = ?';
  const claim = [invitation.id, proof.deviceId, now] as const;
  const results = await batchWithReplay(db, [
    db.prepare(`UPDATE invitations SET accepted_at = ?, accepted_device = ?
      WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`)
      .bind(now, proof.deviceId, invitation.id, now),
    // Si ya era integrante activo, la invitación reemplaza su contraseña: se le avisa
    // la próxima vez que entre (va antes del alta, que lo deja activo en cualquier caso).
    db.prepare(`INSERT INTO account_notices (id, member_id, kind, actor_member_id, device_id, created_at)
      SELECT ?, m.id, 'reinvited', i.created_by, ?, ? FROM invitations i JOIN members m ON m.email = i.email AND m.status = 'active'
      WHERE i.id = ? AND i.accepted_device = ? AND i.accepted_at = ?`)
      .bind(crypto.randomUUID(), proof.deviceId, now, ...claim),
    // Quien ya es integrante conserva rol y permisos; solo suma un dispositivo.
    // Quien había sido retirado vuelve sin la capacidad de publicar.
    db.prepare(`INSERT INTO members (id, email, display_name, role, can_publish, status, joined_at)
      SELECT ?, i.email, ?, 'member', 0, 'active', ? ${claimed}
      ON CONFLICT(email) DO UPDATE SET
        display_name = CASE WHEN members.status = 'revoked' THEN excluded.display_name ELSE members.display_name END,
        joined_at = CASE WHEN members.status = 'revoked' THEN excluded.joined_at ELSE members.joined_at END,
        status = 'active', revoked_at = NULL`)
      .bind(crypto.randomUUID(), optionalName(body.displayName), now, ...claim),
    db.prepare(`INSERT INTO devices (id, member_id, created_at, authenticated_at)
      SELECT ?, (SELECT m.id FROM members m WHERE m.email = i.email), ?, ? ${claimed}
      ON CONFLICT(id) DO UPDATE SET member_id = excluded.member_id, created_at = excluded.created_at, revoked_at = NULL,
        authenticated_at = excluded.authenticated_at`)
      .bind(proof.deviceId, now, now, ...claim),
    // Crea o reemplaza la credencial de esa persona con la clave de este alta.
    db.prepare(upsertCredentialSql(`SELECT (SELECT m.id FROM members m WHERE m.email = i.email) AS member_id,
        ? AS verifier, ? AS updated_at ${claimed}`))
      .bind(await verifierFor(pepper, key), now, ...claim),
    db.prepare(`INSERT INTO audit_events (id, actor_member_id, actor_device_id, action, details, created_at)
      SELECT ?, (SELECT m.id FROM members m WHERE m.email = i.email), ?, 'device.registered', ?, ? ${claimed}`)
      .bind(crypto.randomUUID(), proof.deviceId, JSON.stringify({ invitationId: invitation.id }), now, ...claim),
    // Con la contraseña nueva se cierran sus otros dispositivos y lo que tenían pendiente.
    db.prepare(`UPDATE devices SET revoked_at = ? WHERE member_id = (SELECT m.id FROM members m WHERE m.email = ?)
        AND id <> ? AND revoked_at IS NULL AND EXISTS (SELECT 1 ${claimed})`)
      .bind(now, invitation.email, proof.deviceId, ...claim),
    db.prepare(`UPDATE approvals SET revoked_at = ? WHERE member_id = (SELECT m.id FROM members m WHERE m.email = ?)
        AND device_id <> ? AND consumed_at IS NULL AND revoked_at IS NULL AND EXISTS (SELECT 1 ${claimed})`)
      .bind(now, invitation.email, proof.deviceId, ...claim),
    db.prepare(`UPDATE password_resets SET expires_at = ? WHERE member_id = (SELECT m.id FROM members m WHERE m.email = ?)
        AND used_at IS NULL AND expires_at > ? AND EXISTS (SELECT 1 ${claimed})`)
      .bind(now, invitation.email, now, ...claim),
    ...clearFailuresStatements(db, await emailHashFor(pepper, invitation.email), null, `EXISTS (SELECT 1 ${claimed})`, ...claim),
    replayStatement(db, proof),
  ]);
  if (!results[0]?.meta.changes) throw gone();
  return context.json(await describe(db, proof.deviceId), 201);
});
