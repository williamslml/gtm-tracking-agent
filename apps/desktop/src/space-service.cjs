const { createResetLink, normalizeWorkerOrigin, parseInvitationLink } = require('./space-url.cjs');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

function required(value, pattern) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Solicitud inválida.');
  return value;
}

/**
 * Lista cerrada de lo que la interfaz puede pedir a un espacio. El renderer
 * elige una operación y sus datos; el método y la ruta se arman aquí.
 */
const SPACE_OPERATIONS = Object.freeze({
  'get-space': () => ({ method: 'GET', path: '/v1/space' }),
  'list-members': () => ({ method: 'GET', path: '/v1/members' }),
  'list-invitations': () => ({ method: 'GET', path: '/v1/invitations' }),
  'create-invitation': ({ email }) => ({ method: 'POST', path: '/v1/invitations', body: { email: required(email, /^[^\s@]{1,64}@[^\s@]{1,189}$/) } }),
  'revoke-invitation': ({ invitationId }) => ({ method: 'DELETE', path: `/v1/invitations/${required(invitationId, UUID)}` }),
  'remove-member': ({ memberId }) => ({ method: 'DELETE', path: `/v1/members/${required(memberId, UUID)}` }),
  'set-publish': ({ memberId, canPublish }) => {
    if (typeof canPublish !== 'boolean') throw new Error('Solicitud inválida.');
    return { method: 'PUT', path: `/v1/members/${required(memberId, UUID)}/publish`, body: { canPublish } };
  },
  'remove-device': ({ deviceId }) => ({ method: 'DELETE', path: `/v1/devices/${required(deviceId, DEVICE_ID)}` }),
  // Devuelve `{ link, expiresAt }`: el enlace `gtm-tracking-agent://reset?...` que el dueño comparte.
  'create-password-reset': ({ memberId }) => ({ method: 'POST', path: `/v1/members/${required(memberId, UUID)}/password-reset`, body: {} }),
});
const SPACE_KEY = /^[A-Za-z0-9_-]{43}$/;
const NOTICE_KINDS = new Set(['password_reset', 'reinvited']);

/** Avisos de la cuenta que devuelve el espacio al entrar, validados y acotados. */
function readNotices(value) {
  if (!Array.isArray(value)) return [];
  const text = (item, max) => (typeof item === 'string' && item.length <= max ? item : null);
  return value.slice(0, 20).flatMap((item) => {
    const id = text(item?.id, 64);
    if (!id || !NOTICE_KINDS.has(item?.kind) || !Number.isInteger(item?.createdAt) || item.createdAt <= 0) return [];
    return [{
      id, kind: item.kind, createdAt: item.createdAt, thisDevice: item.thisDevice === true,
      by: { email: text(item?.by?.email, 320), displayName: text(item?.by?.displayName, 100) },
    }];
  });
}

/**
 * `compatibility(accountId, key)`: el código de error si el espacio no se puede
 * usar hasta actualizarlo (`space-update.cjs`, `gate`), o `null`.
 */
function createSpaceService({ proofKeys, directory, client, compatibility = async () => null }) {
  /** Solo se firman solicitudes hacia espacios que ya están en la lista local. */
  function spaceFor(accountId, key) {
    const space = typeof key === 'string' ? directory.find(accountId, key) : null;
    if (!space) throw new Error('El espacio ya no está en este equipo.');
    return space;
  }

  async function run(accountId, key, operation, params) {
    if (!Object.hasOwn(SPACE_OPERATIONS, operation)) throw new Error('Operación no disponible.');
    const space = spaceFor(accountId, key);
    const request = SPACE_OPERATIONS[operation](params && typeof params === 'object' ? params : {});
    // Con «Actualización necesaria» el espacio no se usa hasta actualizarlo: un
    // Worker dos versiones atrás (o más nuevo que esta app) no está garantizado.
    const blocked = await compatibility(accountId, space.key);
    if (blocked) return { ok: false, status: 0, error: blocked };
    const result = await client.request({ accountId, origin: space.workerUrl, ...request });
    // El espacio confirmó que este dispositivo ya no tiene acceso.
    if (result.error === 'access_revoked') directory.remove(accountId, space.key);
    else if (operation === 'get-space' && result.ok) {
      directory.save(accountId, { workerUrl: space.workerUrl, name: result.data.name, role: result.data.member.role });
    } else if (operation === 'create-password-reset' && result.ok) {
      return resetLinkResult(accountId, space, params.memberId, result);
    }
    return result;
  }

  /** El enlace lleva el correo de la persona: su clave se deriva de correo y contraseña. */
  async function resetLinkResult(accountId, space, memberId, result) {
    const members = await client.request({ accountId, origin: space.workerUrl, method: 'GET', path: '/v1/members' });
    const email = members.ok && Array.isArray(members.data?.members)
      ? members.data.members.find((item) => item?.id === memberId)?.email : null;
    if (typeof email !== 'string' || typeof result.data?.token !== 'string') return { ok: false, status: 0, error: 'invalid_response' };
    return {
      ok: true, status: result.status,
      data: { link: createResetLink(space.workerUrl, result.data.token, email), expiresAt: result.data.expiresAt },
    };
  }

  /** `email` es el correo con el que se derivó `key`: el espacio rechaza la invitación si no es el invitado, sin gastarla. */
  async function join(accountId, { invitationLink, displayName, key, email }) {
    const { workerUrl, token } = parseInvitationLink(invitationLink);
    required(key, SPACE_KEY);
    proofKeys.ensureKey(accountId, workerUrl);
    const result = await client.request({
      accountId, origin: workerUrl, method: 'POST', path: '/v1/invitations/accept',
      body: { token, key, ...(typeof email === 'string' ? { email } : {}),
        ...(typeof displayName === 'string' ? { displayName: displayName.trim().slice(0, 100) } : {}) },
    });
    if (result.ok) {
      const space = directory.save(accountId, { workerUrl, name: result.data.spaceName, role: result.data.member.role });
      return { ok: true, space, email: result.data.member.email, notices: readNotices(result.data.notices) };
    }
    // Este equipo ya estaba registrado: basta con volver a agregarlo a la lista.
    if (result.error === 'device_already_registered') {
      const current = await client.request({ accountId, origin: workerUrl, method: 'GET', path: '/v1/space' });
      if (current.ok) {
        const space = directory.save(accountId, { workerUrl, name: current.data.name, role: current.data.member.role });
        return { ok: true, space, email: current.data.member.email };
      }
    }
    return { ok: false, error: result.error };
  }

  async function leave(accountId, key) {
    const space = spaceFor(accountId, key);
    const current = await run(accountId, key, 'get-space');
    if (current.error === 'access_revoked') return { ok: true, workerUrl: space.workerUrl };
    if (!current.ok) return { ok: false, error: current.error };
    const result = await run(accountId, key, 'remove-member', { memberId: current.data.member.id });
    if (!result.ok && result.error !== 'access_revoked') return { ok: false, error: result.error };
    directory.remove(accountId, space.key);
    proofKeys.remove(accountId, space.workerUrl);
    return { ok: true, workerUrl: space.workerUrl };
  }

  /** Inicia sesión en un espacio con la clave de la cuenta y registra este dispositivo. */
  async function login(accountId, { workerUrl, email, key }) {
    const origin = normalizeWorkerOrigin(workerUrl);
    required(key, SPACE_KEY);
    proofKeys.ensureKey(accountId, origin);
    const result = await client.request({ accountId, origin, method: 'POST', path: '/v1/auth/login', body: { email, key } });
    if (!result.ok) return result;
    const space = directory.save(accountId, { workerUrl: origin, name: result.data.spaceName, role: result.data.member.role });
    return { ok: true, space, member: result.data.member, notices: readNotices(result.data.notices) };
  }

  /** Si este equipo tiene un dispositivo registrado en el espacio (sesión iniciada allí). */
  const hasDevice = (accountId, workerUrl) => !!proofKeys.deviceId(accountId, normalizeWorkerOrigin(workerUrl));

  /**
   * Lleva la clave nueva a un espacio con el dispositivo de este equipo. El espacio
   * exige `currentKey` (su clave actual) o que este dispositivo haya entrado ahí hace
   * 10 minutos o menos; si no, responde `reauthentication_required`. El espacio
   * cierra los otros dispositivos de la persona. Devuelve `{ ok, changed }` o el error.
   */
  async function updateCredential(accountId, workerUrl, key, currentKey = null) {
    const origin = normalizeWorkerOrigin(workerUrl);
    required(key, SPACE_KEY);
    if (currentKey !== null) required(currentKey, SPACE_KEY);
    if (!proofKeys.deviceId(accountId, origin)) return { ok: false, error: 'unauthorized' };
    const result = await client.request({
      accountId, origin, method: 'PUT', path: '/v1/me/credential', body: { key, ...(currentKey ? { currentKey } : {}) },
    });
    if (!result.ok) return result;
    return { ok: true, changed: result.data?.changed === true };
  }

  /** El espacio dijo que la persona ya no está: se quita de la lista y se borra la clave del dispositivo. */
  function forgetRemoved(accountId, workerUrl) {
    const origin = normalizeWorkerOrigin(workerUrl);
    const space = directory.list(accountId).find((item) => item.workerUrl === origin);
    if (space) directory.remove(accountId, space.key);
    proofKeys.remove(accountId, origin);
  }

  /** Cambia la clave con un enlace del dueño. El espacio retira los demás dispositivos de la persona. */
  async function resetPassword(accountId, { workerUrl, token, key, email }) {
    required(key, SPACE_KEY);
    proofKeys.ensureKey(accountId, workerUrl);
    const result = await client.request({
      accountId, origin: workerUrl, method: 'POST', path: '/v1/auth/reset',
      body: { token, key, ...(typeof email === 'string' ? { email } : {}) },
    });
    if (!result.ok) return { ok: false, error: result.error, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) };
    const space = directory.save(accountId, { workerUrl, name: result.data.spaceName, role: result.data.member.role });
    return { ok: true, space, member: result.data.member, notices: readNotices(result.data.notices) };
  }

  /** Retira este dispositivo del espacio. Si no responde, igual se borra la clave local. */
  async function removeThisDevice(accountId, workerUrl) {
    const deviceId = proofKeys.deviceId(accountId, workerUrl);
    if (deviceId) {
      await client.request({ accountId, origin: workerUrl, method: 'DELETE', path: `/v1/devices/${deviceId}` }).catch(() => null);
    }
    proofKeys.remove(accountId, workerUrl);
  }

  /** Quita de la lista un espacio que no responde. Conserva la clave del dispositivo. */
  function forget(accountId, key) {
    const space = spaceFor(accountId, key);
    if (space.role === 'owner') throw new Error('No puedes quitar un espacio del que eres propietario.');
    directory.remove(accountId, space.key);
  }

  return Object.freeze({
    list: (accountId) => directory.list(accountId), run, join, login, resetPassword, removeThisDevice, leave, forget,
    hasDevice, updateCredential, forgetRemoved,
  });
}

module.exports = { createSpaceService, SPACE_OPERATIONS };
