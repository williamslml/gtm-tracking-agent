import { Hono } from 'hono';
import {
  clearFailuresStatements, emailHashFor, limitByIp, lockedUntil, parseSpaceKey, PASSWORD_RESET_LIFETIME_SECONDS, recordFailure,
  requirePepper, throttleFor, upsertCredentialSql, verifierFor,
} from '../auth/credentials.js';
import { ACTIVE_CALLER_SQL, batchWithReplay, consumeProof, findDevice, replayStatement } from '../auth/middleware.js';
import type { Env } from '../env.js';
import {
  assertEmailMatchesIfGiven, auditIfChanged, constantTimeEqual, jsonBody, normalizeEmail, nowSeconds, randomHex, requireOwner, ServiceError, sha256Hex,
  tryLater,
} from '../http.js';
import { describe, isActive, noticeStatement } from './enrollment.js';

/** Inicio de sesión con correo y clave, y restablecimiento de la contraseña. */
export const accountRoutes = new Hono<Env>();

const invalidCredentials = () => new ServiceError('invalid_credentials', 401);
/** Ventana en la que haber entrado con este dispositivo sirve para cambiar la contraseña sin la actual. */
export const RECENT_AUTH_SECONDS = 10 * 60;

/** Registra el dispositivo que firma para la persona; si ya era de otra persona activa, no lo toma. */
function registerDeviceStatement(db: D1Database, deviceId: string, memberId: string, now: number, condition: string,
  ...params: Array<string | number>) {
  return db.prepare(`INSERT INTO devices (id, member_id, created_at, authenticated_at) SELECT ?, ?, ?, ? WHERE ${condition}
    ON CONFLICT(id) DO UPDATE SET member_id = excluded.member_id, created_at = excluded.created_at, revoked_at = NULL,
      authenticated_at = excluded.authenticated_at`)
    .bind(deviceId, memberId, now, now, ...params);
}

async function assertDeviceFree(db: D1Database, deviceId: string, memberId: string) {
  const device = await findDevice(db, deviceId);
  if (isActive(device) && device!.memberId !== memberId) throw new ServiceError('device_already_registered', 409);
}

accountRoutes.post('/v1/auth/login', async (context) => {
  const db = context.env.DB;
  const pepper = requirePepper(context.env);
  const ipHash = await limitByIp(db, context.req.raw, pepper);
  const proof = context.get('proof');
  const body = jsonBody(context);
  const email = normalizeEmail(body.email);
  const key = parseSpaceKey(body.key);
  await consumeProof(db, proof);

  const now = nowSeconds();
  // El bloqueo se lleva por correo e IP, y con un tope por correo, exista o no,
  // para que la respuesta nunca delate si hay cuenta.
  const throttle = await throttleFor(pepper, email, ipHash);
  const locked = await lockedUntil(db, throttle);
  if (locked > now) throw tryLater(locked - now);
  const row = await db.prepare(`SELECT m.id AS memberId, m.status, c.verifier
    FROM members m JOIN member_credentials c ON c.member_id = m.id WHERE m.email = ?`)
    .bind(email).first<{ memberId: string; status: string; verifier: string }>();

  // Se calcula siempre, exista o no el correo, para no delatarlo por el tiempo de respuesta.
  const verifier = await verifierFor(pepper, key);
  const matches = constantTimeEqual(verifier, row?.verifier ?? '-'.repeat(43));
  if (!row || !matches) {
    await recordFailure(db, throttle, now);
    throw invalidCredentials();
  }
  // Solo quien conoce la contraseña sabe que ya no está en el espacio: así el
  // escritorio lo quita del directorio y de su lista.
  if (row.status !== 'active') throw new ServiceError('access_revoked', 403);

  await assertDeviceFree(db, proof.deviceId, row.memberId);
  // La credencial se vuelve a comprobar dentro del lote: un restablecimiento simultáneo gana.
  const stillValid = `EXISTS (SELECT 1 FROM member_credentials c JOIN members m ON m.id = c.member_id
    WHERE c.member_id = ? AND c.verifier = ? AND m.status = 'active')`;
  const results = await db.batch([
    registerDeviceStatement(db, proof.deviceId, row.memberId, now, stillValid, row.memberId, verifier),
    auditIfChanged(db, { memberId: row.memberId, deviceId: proof.deviceId }, 'device.signed_in', {}, now),
    // El acierto reinicia el contador de esta IP y el tope del correo.
    ...clearFailuresStatements(db, throttle.emailHash, throttle.ipHash, stillValid, row.memberId, verifier),
  ]);
  if (!results[0]?.meta.changes) throw invalidCredentials();
  return context.json(await describe(db, proof.deviceId), 201);
});

accountRoutes.post('/v1/auth/reset', async (context) => {
  const db = context.env.DB;
  const pepper = requirePepper(context.env);
  await limitByIp(db, context.req.raw, pepper);
  const proof = context.get('proof');
  const body = jsonBody(context);
  const token = typeof body.token === 'string' ? body.token : '';
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new ServiceError('invalid_reset_link', 400);
  const key = parseSpaceKey(body.key);

  const reset = await db.prepare(`SELECT r.id, r.member_id AS memberId, r.created_by AS createdBy, r.expires_at AS expiresAt,
      r.used_at AS usedAt, r.used_device AS usedDevice, m.status, m.email
    FROM password_resets r JOIN members m ON m.id = r.member_id WHERE r.token_hash = ?`)
    .bind(await sha256Hex(token.toLowerCase())).first<{
      id: string; memberId: string; createdBy: string; expiresAt: number; usedAt: number | null; usedDevice: string | null;
      status: string; email: string;
    }>();
  const gone = () => new ServiceError('reset_link_expired_or_used', 410);
  const now = nowSeconds();
  if (!reset || reset.status !== 'active') throw gone();
  if (reset.usedAt !== null) {
    // Solo el dispositivo que lo usó puede volver a pedir la misma respuesta.
    const device = await findDevice(db, proof.deviceId);
    if (reset.usedDevice !== proof.deviceId || !isActive(device) || device!.memberId !== reset.memberId) throw gone();
    await consumeProof(db, proof);
    return context.json(await describe(db, proof.deviceId));
  }
  if (reset.expiresAt <= now) throw gone();
  assertEmailMatchesIfGiven(body.email, reset.email);
  await assertDeviceFree(db, proof.deviceId, reset.memberId);

  // Condición común: este lote es el que usó el enlace.
  const claimed = `EXISTS (SELECT 1 FROM password_resets r WHERE r.id = ? AND r.used_device = ? AND r.used_at = ?)`;
  const claim = [reset.id, proof.deviceId, now] as const;
  // Todo en un lote: la clave nueva, el cierre de los dispositivos anteriores y el alta del que firma.
  const results = await batchWithReplay(db, [
    db.prepare(`UPDATE password_resets SET used_at = ?, used_device = ?
      WHERE id = ? AND used_at IS NULL AND expires_at > ?
        AND EXISTS (SELECT 1 FROM members m WHERE m.id = password_resets.member_id AND m.status = 'active')`)
      .bind(now, proof.deviceId, reset.id, now),
    db.prepare(upsertCredentialSql(`SELECT ? AS member_id, ? AS verifier, ? AS updated_at WHERE ${claimed}`))
      .bind(reset.memberId, await verifierFor(pepper, key), now, ...claim),
    db.prepare(`UPDATE devices SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL AND ${claimed}`)
      .bind(now, reset.memberId, ...claim),
    db.prepare(`UPDATE approvals SET revoked_at = ? WHERE member_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
        AND ${claimed}`)
      .bind(now, reset.memberId, ...claim),
    registerDeviceStatement(db, proof.deviceId, reset.memberId, now, claimed, ...claim),
    // La clave nueva empieza sin fallos ni bloqueo, desde cualquier IP.
    ...clearFailuresStatements(db, await emailHashFor(pepper, reset.email), null, claimed, ...claim),
    db.prepare(`INSERT INTO audit_events (id, actor_member_id, actor_device_id, action, details, created_at)
      SELECT ?, ?, ?, 'member.password_reset', ?, ? WHERE ${claimed}`)
      .bind(crypto.randomUUID(), reset.memberId, proof.deviceId, JSON.stringify({ resetId: reset.id }), now, ...claim),
    // Aviso para la persona: lo verá al entrar desde otro equipo, aunque el enlace lo haya usado otra persona.
    noticeStatement(db, { memberId: reset.memberId, kind: 'password_reset', actorMemberId: reset.createdBy, deviceId: proof.deviceId, now },
      claimed, ...claim),
    replayStatement(db, proof),
  ]);
  if (!results[0]?.meta.changes) throw gone();
  return context.json(await describe(db, proof.deviceId), 201);
});

/** Enlace para que una persona elija otra contraseña. Solo quien organiza lo genera. */
accountRoutes.post('/v1/members/:id/password-reset', async (context) => {
  const caller = context.get('caller');
  requireOwner(caller);
  requirePepper(context.env);
  const db = context.env.DB;
  const target = await db.prepare(`SELECT id FROM members WHERE id = ? AND status = 'active'`)
    .bind(context.req.param('id')).first<{ id: string }>();
  if (!target) throw new ServiceError('member_not_found', 404);
  const token = randomHex(32);
  const id = crypto.randomUUID();
  const now = nowSeconds();
  const expiresAt = now + PASSWORD_RESET_LIFETIME_SECONDS;
  const results = await db.batch([
    // Solo un enlace vigente por persona: el nuevo reemplaza al anterior.
    db.prepare(`UPDATE password_resets SET expires_at = ? WHERE member_id = ? AND used_at IS NULL AND expires_at > ?
        AND ${ACTIVE_CALLER_SQL}`)
      .bind(now, target.id, now, caller.memberId, caller.deviceId),
    db.prepare(`INSERT INTO password_resets (id, token_hash, member_id, created_by, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE ${ACTIVE_CALLER_SQL}`)
      .bind(id, await sha256Hex(token), target.id, caller.memberId, now, expiresAt, caller.memberId, caller.deviceId),
    auditIfChanged(db, caller, 'member.password_reset_link_created', { memberId: target.id }, now),
  ]);
  if (!results[1]?.meta.changes) throw new ServiceError('access_revoked', 403);
  // El token solo se devuelve aquí; en la base queda su hash.
  return context.json({ token, expiresAt }, 201);
});

/**
 * Contraseña nueva desde un dispositivo con la sesión iniciada. El escritorio la
 * usa para llevar a este espacio la contraseña que la persona cambió en otro. Se
 * cierran sus otros dispositivos, como al restablecerla.
 */
accountRoutes.put('/v1/me/credential', async (context) => {
  const caller = context.get('caller');
  const db = context.env.DB;
  const pepper = requirePepper(context.env);
  const ipHash = await limitByIp(db, context.req.raw, pepper);
  const body = jsonBody(context);
  const key = parseSpaceKey(body.key);
  const now = nowSeconds();
  const current = await db.prepare(`SELECT c.verifier, d.authenticated_at AS authenticatedAt
    FROM devices d LEFT JOIN member_credentials c ON c.member_id = d.member_id WHERE d.id = ?`)
    .bind(caller.deviceId).first<{ verifier: string | null; authenticatedAt: number | null }>();

  // Prueba reciente de la contraseña de ESTE espacio: la clave actual, o haber entrado
  // con este dispositivo hace 10 minutos o menos. La firma del dispositivo sola no basta:
  // un equipo desbloqueado y desatendido no debe poder dejar fuera a la persona.
  if (body.currentKey !== undefined) {
    const throttle = await throttleFor(pepper, caller.email, ipHash);
    const locked = await lockedUntil(db, throttle);
    if (locked > now) throw tryLater(locked - now);
    const matches = constantTimeEqual(await verifierFor(pepper, parseSpaceKey(body.currentKey)), current?.verifier ?? '-'.repeat(43));
    if (!matches) {
      await recordFailure(db, throttle, now);
      throw invalidCredentials();
    }
  } else if (!current?.authenticatedAt || now - current.authenticatedAt > RECENT_AUTH_SECONDS) {
    throw new ServiceError('reauthentication_required', 403);
  }

  const verifier = await verifierFor(pepper, key);
  // Ya era esta: no hay nada que cerrar. Va después de la prueba para no servir de oráculo.
  if (current?.verifier && constantTimeEqual(current.verifier, verifier)) return context.json({ changed: false });

  const active = [caller.memberId, caller.deviceId] as const;
  const results = await db.batch([
    db.prepare(upsertCredentialSql(`SELECT ? AS member_id, ? AS verifier, ? AS updated_at WHERE ${ACTIVE_CALLER_SQL}`))
      .bind(caller.memberId, verifier, now, ...active),
    auditIfChanged(db, caller, 'member.password_changed', {}, now),
    db.prepare(`UPDATE devices SET revoked_at = ? WHERE member_id = ? AND id <> ? AND revoked_at IS NULL AND ${ACTIVE_CALLER_SQL}`)
      .bind(now, caller.memberId, caller.deviceId, ...active),
    db.prepare(`UPDATE approvals SET revoked_at = ? WHERE member_id = ? AND device_id <> ? AND consumed_at IS NULL
        AND revoked_at IS NULL AND ${ACTIVE_CALLER_SQL}`)
      .bind(now, caller.memberId, caller.deviceId, ...active),
    // Un enlace pendiente para restablecerla ya no hace falta.
    db.prepare(`UPDATE password_resets SET expires_at = ? WHERE member_id = ? AND used_at IS NULL AND expires_at > ?
        AND ${ACTIVE_CALLER_SQL}`)
      .bind(now, caller.memberId, now, ...active),
    ...clearFailuresStatements(db, await emailHashFor(pepper, caller.email), null, ACTIVE_CALLER_SQL, ...active),
    // Este dispositivo acaba de fijar la contraseña: cuenta como prueba reciente.
    db.prepare('UPDATE devices SET authenticated_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, caller.deviceId),
  ]);
  if (!results[0]?.meta.changes) throw new ServiceError('access_revoked', 403);
  return context.json({ changed: true });
});
