import { Hono } from 'hono';
import { ACTIVE_CALLER_SQL } from '../auth/middleware.js';
import { assertEmailAllowed } from '../email-policy.js';
import type { Env } from '../env.js';
import {
  auditIfChanged, jsonBody, normalizeEmail, nowSeconds, randomHex, requireOwner, ServiceError, sha256Hex,
} from '../http.js';

export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

/** Administración de invitaciones, reservada a quien organiza. La aceptación está en `enrollment`. */
export const invitationRoutes = new Hono<Env>();

invitationRoutes.post('/v1/invitations', async (context) => {
  const caller = context.get('caller');
  requireOwner(caller);
  const email = normalizeEmail(jsonBody(context).email);
  assertEmailAllowed(email);
  const db = context.env.DB;
  const token = randomHex(32);
  const id = crypto.randomUUID();
  const now = nowSeconds();
  const expiresAt = now + INVITATION_LIFETIME_SECONDS;
  const existing = await db.prepare(`SELECT 1 FROM members WHERE email = ? AND status = 'active'`).bind(email).first();
  const results = await db.batch([
    // Solo un enlace vigente por correo: el nuevo reemplaza al anterior.
    db.prepare(`UPDATE invitations SET revoked_at = ? WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL
        AND ${ACTIVE_CALLER_SQL}`)
      .bind(now, email, caller.memberId, caller.deviceId),
    db.prepare(`INSERT INTO invitations (id, token_hash, email, created_by, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE ${ACTIVE_CALLER_SQL}`)
      .bind(id, await sha256Hex(token), email, caller.memberId, now, expiresAt, caller.memberId, caller.deviceId),
    auditIfChanged(db, caller, 'invitation.created', { invitationId: id }, now),
  ]);
  if (!results[1]?.meta.changes) throw new ServiceError('access_revoked', 403);
  // El token solo se devuelve aquí; en la base queda su hash.
  return context.json({ id, token, email, expiresAt, existingMember: !!existing }, 201);
});

invitationRoutes.get('/v1/invitations', async (context) => {
  requireOwner(context.get('caller'));
  const rows = await context.env.DB.prepare(`SELECT id, email, created_at AS createdAt, expires_at AS expiresAt
    FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
    ORDER BY created_at DESC, id LIMIT 100`).bind(nowSeconds()).all();
  return context.json({ invitations: rows.results ?? [] });
});

invitationRoutes.delete('/v1/invitations/:id', async (context) => {
  const caller = context.get('caller');
  requireOwner(caller);
  const id = context.req.param('id');
  const db = context.env.DB;
  const now = nowSeconds();
  const results = await db.batch([
    db.prepare('UPDATE invitations SET revoked_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL').bind(now, id),
    auditIfChanged(db, caller, 'invitation.revoked', { invitationId: id }, now),
  ]);
  if (!results[0]?.meta.changes) throw new ServiceError('invitation_not_found', 404);
  return context.body(null, 204);
});
