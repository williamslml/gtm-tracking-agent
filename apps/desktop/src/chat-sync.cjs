const {
  decryptConversation, encryptConversation, generateDataKey, syncIdFor, unwrapDataKey, wrapDataKey,
} = require('./chat-crypto.cjs');

/** Igual que el Worker: 512 KiB de texto cifrado por conversación, en base64url. */
const MAX_CIPHERTEXT_CHARACTERS = Math.ceil((512 * 1024 * 4) / 3);
const MAX_PAGES = 200;
const CONVERSATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

class ChatSyncError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** Fallo de una solicitud al Worker, traducido a un motivo para la interfaz. */
function failure(result) {
  if (result.status === 401 || result.status === 403) return new ChatSyncError('access_revoked');
  return new ChatSyncError('unavailable');
}

/**
 * Espacios candidatos para guardar el historial: primero donde la persona
 * organiza, luego el de alta más antigua (desempate por dirección). Ver
 * `docs/ARCHITECTURE.md`, historial de chat privado.
 */
function orderedSpaces(spaces) {
  return [...spaces].sort((left, right) => {
    if (left.role !== right.role) return left.role === 'owner' ? -1 : 1;
    const joined = (left.joinedAt ?? Number.MAX_SAFE_INTEGER) - (right.joinedAt ?? Number.MAX_SAFE_INTEGER);
    return joined || left.workerUrl.localeCompare(right.workerUrl);
  });
}

/** Versión que decide qué copia gana: el último turno o el último cambio (renombrar, reabrir). */
function versionOf(conversation) {
  return Math.max(Number(conversation.updatedAt) || 0, Number(conversation.changedAt) || 0);
}

/**
 * Historial de chat privado sincronizado entre los equipos de la persona,
 * cifrado de punta a punta. Vive en el Worker de un espacio de la cuenta, pero
 * ni el resto del espacio, ni quien organiza, ni Cloudflare pueden leerlo:
 * la clave de datos solo existe envuelta con la contraseña o en este equipo.
 *
 * - `currentAccountId()`: cuenta de la sesión, o null.
 * - `wrapKey()`: clave derivada de la contraseña si la sesión está desbloqueada, o null.
 */
function createChatSync({ currentAccountId, wrapKey, localSpaces, client, keyStore }) {
  let active = null;
  let queue = Promise.resolve();

  function exclusive(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  const request = (accountId, origin, method, path, body = null) =>
    client.request({ accountId, origin, method, path, body });

  async function storeKey(accountId, origin, dataKey, wrapped, mode, discardChats = false) {
    const result = await request(accountId, origin, 'PUT', '/v1/me/chat-key', { wrappedKey: wrapped, mode, ...(discardChats ? { discardChats } : {}) });
    if (result.ok) return result.data.updatedAt;
    if (result.error === 'key_exists') return null;
    throw failure(result);
  }

  /** Busca la clave en los espacios de la cuenta; si no hay, la crea en el preferido. */
  async function resolve(accountId, wrap, attempt = 0) {
    const spaces = orderedSpaces(localSpaces.list(accountId));
    if (!spaces.length) throw new ChatSyncError('no_space');
    const cached = keyStore.read(accountId);
    const origins = spaces.map((space) => space.workerUrl);
    // La copia local indica dónde estaba el historial: se revisa primero.
    if (cached && origins.includes(cached.origin)) origins.unshift(...origins.splice(origins.indexOf(cached.origin), 1));

    const reachable = [];
    let found = null;
    for (const origin of origins) {
      const result = await request(accountId, origin, 'GET', '/v1/me/chat-key');
      // Un espacio del que la persona ya no es parte no cuenta; un corte de red sí detiene todo
      // para no crear una segunda clave por error.
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) continue;
        throw failure(result);
      }
      reachable.push(origin);
      if (typeof result.data?.wrappedKey === 'string') {
        found = { origin, wrappedKey: result.data.wrappedKey, updatedAt: Number(result.data.updatedAt) || 0 };
        break;
      }
    }
    if (!found && !reachable.length) throw new ChatSyncError('access_revoked');

    let notice = cached?.notice ?? null;
    let dataKey;
    let origin;
    let updatedAt;
    if (found) {
      origin = found.origin;
      try {
        dataKey = unwrapDataKey(wrap, found.wrappedKey);
        updatedAt = found.updatedAt;
      } catch {
        // Envuelta con una contraseña anterior (restablecimiento). Si este equipo
        // conserva la clave, se vuelve a envolver con la nueva y no se pierde nada.
        // Si no, se empieza otra: el historial guardado con la anterior ya no se puede leer.
        if (cached) {
          dataKey = cached.dataKey;
          updatedAt = await storeKey(accountId, origin, dataKey, wrapDataKey(wrap, dataKey), 'replace');
        } else {
          dataKey = generateDataKey();
          updatedAt = await storeKey(accountId, origin, dataKey, wrapDataKey(wrap, dataKey), 'replace', true);
          notice = 'history_reset';
        }
      }
    } else {
      origin = reachable[0];
      dataKey = cached?.dataKey ?? generateDataKey();
      updatedAt = await storeKey(accountId, origin, dataKey, wrapDataKey(wrap, dataKey), 'create');
      // Otro equipo la creó al mismo tiempo: se usa la suya.
      if (updatedAt === null) {
        if (attempt > 0) throw new ChatSyncError('unavailable');
        return resolve(accountId, wrap, attempt + 1);
      }
    }
    const syncId = syncIdFor(dataKey, origin, updatedAt);
    keyStore.write(accountId, { origin, dataKey, syncId, notice });
    return { accountId, origin, dataKey, syncId, verified: true };
  }

  /** Clave lista para usar. Con la contraseña en memoria se comprueba contra el Worker. */
  async function ensure() {
    const accountId = currentAccountId();
    if (!accountId) throw new ChatSyncError('signed_out');
    if (active?.accountId === accountId && active.verified) return active;
    const wrap = wrapKey();
    if (wrap) {
      try {
        active = await resolve(accountId, wrap);
      } finally {
        // La clave derivada de la contraseña no queda en memoria después de usarla.
        wrap.fill(0);
      }
      return active;
    }
    if (active?.accountId === accountId) return active;
    const cached = keyStore.read(accountId);
    if (!cached) throw new ChatSyncError('locked');
    active = { accountId, origin: cached.origin, dataKey: cached.dataKey, syncId: cached.syncId, verified: false };
    return active;
  }

  /** El aviso de historial reiniciado se entrega una sola vez. */
  function takeNotice(accountId) {
    const cached = keyStore.read(accountId);
    if (!cached?.notice) return null;
    keyStore.write(accountId, { ...cached, notice: null });
    return cached.notice;
  }

  const fail = (error) => ({ ok: false, error: error instanceof ChatSyncError ? error.code : 'unavailable' });

  /** Si el Worker rechaza al dispositivo, la próxima operación vuelve a buscar la clave. */
  function forgetOnRevoked(error) {
    if (error instanceof ChatSyncError && error.code === 'access_revoked') active = null;
    return fail(error);
  }

  const status = () => exclusive(async () => {
    try {
      const key = await ensure();
      return { ok: true, state: 'ready', syncId: key.syncId, notice: takeNotice(key.accountId) };
    } catch (error) {
      const result = forgetOnRevoked(error);
      return { ok: true, state: result.error };
    }
  });

  /**
   * Cambios desde `since`. Si `syncId` no coincide con el actual (otra clave u
   * otro espacio), se entrega todo desde el principio con `restarted: true`.
   */
  const pull = (input = {}) => exclusive(async () => {
    try {
      const key = await ensure();
      const restarted = input.syncId !== key.syncId;
      let cursor = !restarted && /^(0|[1-9][0-9]{0,15})$/.test(input.since ?? '') ? input.since : '0';
      const conversations = [];
      const deleted = [];
      let unreadable = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await request(key.accountId, key.origin, 'GET', `/v1/me/chats?since=${cursor}`);
        if (!result.ok) throw failure(result);
        for (const chat of Array.isArray(result.data?.chats) ? result.data.chats : []) {
          if (typeof chat?.id !== 'string' || !CONVERSATION_ID.test(chat.id) || !Number.isSafeInteger(chat.updatedAt)) continue;
          if (chat.deleted) {
            deleted.push({ id: chat.id, updatedAt: chat.updatedAt });
            continue;
          }
          try {
            conversations.push(decryptConversation(key.dataKey, chat.id, chat.ciphertext));
          } catch {
            // Guardada con otra clave o alterada: no se puede leer y se omite.
            unreadable += 1;
          }
        }
        if (typeof result.data?.next === 'string' && /^[0-9]{1,16}$/.test(result.data.next)) cursor = result.data.next;
        if (!result.data?.hasMore) break;
      }
      return { ok: true, syncId: key.syncId, next: cursor, restarted, conversations, deleted, unreadable,
        notice: takeNotice(key.accountId) };
    } catch (error) {
      return forgetOnRevoked(error);
    }
  });

  const push = (conversation) => exclusive(async () => {
    try {
      const key = await ensure();
      const ciphertext = encryptConversation(key.dataKey, conversation.id, conversation);
      if (ciphertext.length > MAX_CIPHERTEXT_CHARACTERS) return { ok: false, error: 'too_large' };
      const result = await request(key.accountId, key.origin, 'PUT', `/v1/me/chats/${encodeURIComponent(conversation.id)}`,
        { updatedAt: versionOf(conversation), ciphertext });
      if (!result.ok) throw failure(result);
      return { ok: true, applied: result.data?.applied === true };
    } catch (error) {
      return forgetOnRevoked(error);
    }
  });

  const remove = ({ id, deletedAt }) => exclusive(async () => {
    try {
      const key = await ensure();
      const result = await request(key.accountId, key.origin, 'DELETE',
        `/v1/me/chats/${encodeURIComponent(id)}?updatedAt=${Math.floor(deletedAt)}`);
      if (!result.ok) throw failure(result);
      return { ok: true, applied: result.data?.applied === true };
    } catch (error) {
      return forgetOnRevoked(error);
    }
  });

  /**
   * Avisos de la cuenta (los llama el servicio de identidad):
   * - `sessionChanged`: hay una contraseña nueva en memoria (inicio de sesión,
   *   desbloqueo, invitación o restablecimiento). Se vuelve a comprobar la clave enseguida.
   * - `signedOut`: se borra la copia local de la clave.
   */
  const hooks = Object.freeze({
    sessionChanged() {
      active = null;
      void exclusive(() => ensure()).catch(() => {});
    },
    signedOut(accountId) {
      active = null;
      keyStore.clear(accountId);
      // Y de nuevo tras lo que estuviera en curso, por si alcanzó a guardarla.
      void exclusive(async () => { active = null; keyStore.clear(accountId); }).catch(() => {});
    },
  });

  return Object.freeze({ status, pull, push, remove, hooks });
}

module.exports = { createChatSync, orderedSpaces, MAX_CIPHERTEXT_CHARACTERS };
