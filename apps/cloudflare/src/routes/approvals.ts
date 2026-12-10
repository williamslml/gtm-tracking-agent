import { Hono } from 'hono';
import type { Env } from '../env.js';
import { auditIfChanged, auditStatement, jsonBody, nowSeconds, ServiceError } from '../http.js';

export const APPROVAL_LIFETIME_SECONDS = 10 * 60;

/**
 * Constancias de publicación. Solo un integrante con «Puede publicar» las crea,
 * solo sirven para el mismo dispositivo y la misma versión exacta, vencen y se
 * consumen una sola vez. El Worker nunca publica: quien publica debe consumir la
 * aprobación con éxito antes de llamar a Google.
 */
export const approvalRoutes = new Hono<Env>();

const CAN_PUBLISH_SQL = `EXISTS (SELECT 1 FROM devices d JOIN members m ON m.id = d.member_id
  WHERE m.id = ? AND d.id = ? AND d.revoked_at IS NULL AND m.status = 'active' AND (m.role = 'owner' OR m.can_publish = 1))`;

function binding(body: Record<string, unknown>) {
  const text = (value: unknown, pattern: RegExp) => {
    if (typeof value !== 'string' || !pattern.test(value)) throw new ServiceError('invalid_approval', 400);
    return value;
  };
  return {
    containerId: text(body.containerId, /^[A-Za-z0-9._/-]{1,128}$/),
    versionId: text(body.versionId, /^[A-Za-z0-9._-]{1,64}$/),
    fingerprint: text(body.fingerprint, /^[A-Za-z0-9._:=+/-]{1,128}$/),
  };
}

approvalRoutes.post('/v1/approvals', async (context) => {
  const caller = context.get('caller');
  if (!caller.canPublish) throw new ServiceError('publish_not_allowed', 403);
  const target = binding(jsonBody(context));
  const db = context.env.DB;
  const id = crypto.randomUUID();
  const now = nowSeconds();
  const expiresAt = now + APPROVAL_LIFETIME_SECONDS;
  const results = await db.batch([
    db.prepare(`INSERT INTO approvals (id, member_id, device_id, container_id, version_id, fingerprint, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${CAN_PUBLISH_SQL}`)
      .bind(id, caller.memberId, caller.deviceId, target.containerId, target.versionId, target.fingerprint, now, expiresAt,
        caller.memberId, caller.deviceId),
    auditIfChanged(db, caller, 'approval.created', { approvalId: id, ...target }, now),
  ]);
  if (!results[0]?.meta.changes) throw new ServiceError('publish_not_allowed', 403);
  return context.json({ id, expiresAt, ...target }, 201);
});

approvalRoutes.post('/v1/approvals/:id/consume', async (context) => {
  const caller = context.get('caller');
  const target = binding(jsonBody(context));
  const db = context.env.DB;
  const id = context.req.param('id');
  const now = nowSeconds();
  // Una sola sentencia condicional: dos solicitudes simultáneas no pueden ganar ambas.
  const results = await db.batch([
    db.prepare(`UPDATE approvals SET consumed_at = ?
      WHERE id = ? AND member_id = ? AND device_id = ? AND container_id = ? AND version_id = ? AND fingerprint = ?
        AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
        AND ${CAN_PUBLISH_SQL}`)
      .bind(now, id, caller.memberId, caller.deviceId, target.containerId, target.versionId, target.fingerprint, now,
        caller.memberId, caller.deviceId),
    auditIfChanged(db, caller, 'approval.consumed', { approvalId: id, ...target }, now),
  ]);
  if (results[0]?.meta.changes) return context.json({ id, consumedAt: now, ...target });

  const row = await db.prepare(`SELECT member_id AS memberId, device_id AS deviceId, container_id AS containerId,
      version_id AS versionId, fingerprint, expires_at AS expiresAt, consumed_at AS consumedAt, revoked_at AS revokedAt
    FROM approvals WHERE id = ?`).bind(id).first<{
      memberId: string; deviceId: string; containerId: string; versionId: string; fingerprint: string;
      expiresAt: number; consumedAt: number | null; revokedAt: number | null;
    }>();
  if (!row || row.memberId !== caller.memberId || row.deviceId !== caller.deviceId) throw new ServiceError('approval_not_found', 404);
  const rejection =
    row.consumedAt !== null ? new ServiceError('approval_already_used', 409)
    : row.revokedAt !== null ? new ServiceError('approval_revoked', 409)
    : row.expiresAt <= now ? new ServiceError('approval_expired', 410)
    : row.containerId !== target.containerId || row.versionId !== target.versionId || row.fingerprint !== target.fingerprint
      ? new ServiceError('approval_mismatch', 409)
      : new ServiceError('publish_not_allowed', 403);
  await auditStatement(db, caller, 'approval.rejected', { approvalId: id, reason: rejection.code }, now).run();
  throw rejection;
});
