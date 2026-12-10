import { Hono } from 'hono';
import type { Env, Role } from '../env.js';
import { auditIfChanged, jsonBody, nowSeconds, requireOwner, ServiceError } from '../http.js';

export const memberRoutes = new Hono<Env>();

memberRoutes.get('/v1/space', async (context) => {
  const space = await context.env.DB.prepare('SELECT name, created_at AS createdAt FROM space WHERE id = 1')
    .first<{ name: string; createdAt: number }>();
  if (!space) throw new ServiceError('space_not_initialized', 409);
  const caller = context.get('caller');
  return context.json({
    name: space.name,
    createdAt: space.createdAt,
    deviceId: caller.deviceId,
    member: {
      id: caller.memberId,
      email: caller.email,
      displayName: caller.displayName,
      role: caller.role,
      canPublish: caller.canPublish,
    },
  });
});

memberRoutes.get('/v1/members', async (context) => {
  const caller = context.get('caller');
  const db = context.env.DB;
  const [members, devices] = await Promise.all([
    db.prepare(`SELECT id, email, display_name AS displayName, role, can_publish AS canPublish, joined_at AS joinedAt
      FROM members WHERE status = 'active' ORDER BY joined_at, id LIMIT 200`)
      .all<{ id: string; email: string; displayName: string | null; role: Role; canPublish: number; joinedAt: number }>(),
    // Los dispositivos de otras personas solo los ve quien organiza.
    db.prepare(`SELECT id, member_id AS memberId, created_at AS createdAt FROM devices
      WHERE revoked_at IS NULL AND (? = 'owner' OR member_id = ?) ORDER BY created_at, id LIMIT 1000`)
      .bind(caller.role, caller.memberId).all<{ id: string; memberId: string; createdAt: number }>(),
  ]);
  return context.json({
    members: (members.results ?? []).map((member) => ({
      ...member,
      canPublish: member.canPublish === 1,
      devices: (devices.results ?? [])
        .filter((device) => device.memberId === member.id)
        .map((device) => ({ id: device.id, createdAt: device.createdAt, current: device.id === caller.deviceId })),
    })),
  });
});

async function activeMember(db: D1Database, memberId: string) {
  const row = await db.prepare(`SELECT id, email, role FROM members WHERE id = ? AND status = 'active'`)
    .bind(memberId).first<{ id: string; email: string; role: Role }>();
  if (!row) throw new ServiceError('member_not_found', 404);
  return row;
}

/** Retirar a otra persona (organizador) o salir del espacio (uno mismo). */
memberRoutes.delete('/v1/members/:id', async (context) => {
  const caller = context.get('caller');
  const db = context.env.DB;
  const targetId = context.req.param('id');
  const self = targetId === caller.memberId;
  if (!self) requireOwner(caller);
  const target = await activeMember(db, targetId);
  if (target.role === 'owner') throw new ServiceError(self ? 'owner_cannot_leave_space' : 'cannot_revoke_owner', 409);
  const now = nowSeconds();
  await db.batch([
    db.prepare(`UPDATE members SET status = 'revoked', can_publish = 0, revoked_at = ?
      WHERE id = ? AND status = 'active' AND role <> 'owner'`).bind(now, target.id),
    auditIfChanged(db, caller, self ? 'member.left' : 'member.revoked', { memberId: target.id }, now),
    db.prepare('UPDATE devices SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL').bind(now, target.id),
    db.prepare('UPDATE approvals SET revoked_at = ? WHERE member_id = ? AND consumed_at IS NULL AND revoked_at IS NULL')
      .bind(now, target.id),
    // Un enlace pendiente no debe permitir volver a entrar.
    db.prepare('UPDATE invitations SET revoked_at = ? WHERE email = ? AND accepted_at IS NULL AND revoked_at IS NULL')
      .bind(now, target.email),
    // Tampoco un enlace para restablecer la contraseña.
    db.prepare('UPDATE password_resets SET expires_at = ? WHERE member_id = ? AND used_at IS NULL AND expires_at > ?')
      .bind(now, target.id, now),
    // Su historial de chat privado (cifrado) y su clave envuelta se borran del espacio.
    db.prepare('DELETE FROM private_chats WHERE member_id = ?').bind(target.id),
    db.prepare('DELETE FROM member_keys WHERE member_id = ?').bind(target.id),
    // Sus avisos de cuenta tampoco sirven si vuelve: empieza de nuevo.
    db.prepare('DELETE FROM account_notices WHERE member_id = ?').bind(target.id),
  ]);
  return context.body(null, 204);
});

memberRoutes.put('/v1/members/:id/publish', async (context) => {
  const caller = context.get('caller');
  requireOwner(caller);
  const { canPublish } = jsonBody(context);
  if (typeof canPublish !== 'boolean') throw new ServiceError('invalid_request', 400);
  const db = context.env.DB;
  const target = await activeMember(db, context.req.param('id'));
  if (target.role === 'owner') throw new ServiceError('owner_always_publishes', 409);
  const now = nowSeconds();
  const statements = [
    db.prepare(`UPDATE members SET can_publish = ? WHERE id = ? AND status = 'active' AND can_publish <> ?`)
      .bind(Number(canPublish), target.id, Number(canPublish)),
    auditIfChanged(db, caller, canPublish ? 'member.publish_granted' : 'member.publish_removed', { memberId: target.id }, now),
  ];
  if (!canPublish) {
    statements.push(db.prepare('UPDATE approvals SET revoked_at = ? WHERE member_id = ? AND consumed_at IS NULL AND revoked_at IS NULL')
      .bind(now, target.id));
  }
  await db.batch(statements);
  return context.json({ memberId: target.id, canPublish });
});

/** Quitar un dispositivo perdido o antiguo sin retirar a la persona, o cerrar la sesión en el propio. */
memberRoutes.delete('/v1/devices/:id', async (context) => {
  const caller = context.get('caller');
  const db = context.env.DB;
  const deviceId = context.req.param('id');
  const device = await db.prepare('SELECT member_id AS memberId FROM devices WHERE id = ? AND revoked_at IS NULL')
    .bind(deviceId).first<{ memberId: string }>();
  // A quien no organiza no se le confirma si existen dispositivos ajenos.
  if (!device || (caller.role !== 'owner' && device.memberId !== caller.memberId)) throw new ServiceError('device_not_found', 404);
  const now = nowSeconds();
  await db.batch([
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, deviceId),
    auditIfChanged(db, caller, 'device.revoked', { memberId: device.memberId }, now),
    db.prepare('UPDATE approvals SET revoked_at = ? WHERE device_id = ? AND consumed_at IS NULL AND revoked_at IS NULL')
      .bind(now, deviceId),
  ]);
  return context.body(null, 204);
});

memberRoutes.get('/v1/audit', async (context) => {
  requireOwner(context.get('caller'));
  const rows = await context.env.DB.prepare(`SELECT a.id, a.actor_member_id AS memberId, m.email, a.action, a.details,
      a.created_at AS createdAt
    FROM audit_events a LEFT JOIN members m ON m.id = a.actor_member_id
    ORDER BY a.created_at DESC, a.rowid DESC LIMIT 100`)
    .all<{ id: string; memberId: string; email: string | null; action: string; details: string; createdAt: number }>();
  return context.json({ events: (rows.results ?? []).map((row) => ({ ...row, details: JSON.parse(row.details) as unknown })) });
});
