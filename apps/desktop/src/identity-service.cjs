const {
  accountIdFor, chatWrapKeyFor, deriveMaster, directoryKeyFor, emailProblem, normalizeEmail, passwordProblem, spaceKeyFor, wipe,
} = require('./identity-crypto.cjs');
const { parseInvitationLink, parseResetLink } = require('./space-url.cjs');

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const NO_SESSION = 'Inicia sesión para continuar.';
const LOCKED = 'Vuelve a escribir tu contraseña para continuar.';

/**
 * Cuenta de la persona en este equipo. La contraseña solo se usa para derivar la
 * clave maestra, que vive en memoria mientras la app está abierta; en disco solo
 * quedan el correo, el nombre, las claves de los dispositivos y los avisos ya vistos.
 *
 * Una sola contraseña para todos los espacios: si cambia en uno (enlace de quien
 * organiza o invitación nueva), este equipo la lleva a los demás espacios donde
 * tiene la sesión iniciada (`PUT /v1/me/credential`, firmado por su dispositivo) y
 * actualiza el directorio. Los espacios que no pudo actualizar quedan en
 * `passwordStatus.stale` con una acción para resolverlos (`updateOldPassword`).
 *
 * `chatKeys` (opcional) recibe los avisos de la cuenta que necesita el historial
 * de chat privado: contraseña nueva en memoria y cierre de sesión.
 */
function createIdentityService({ store, accounts, spaces, localSpaces, chatKeys = null }) {
  let account = store.readAccount();
  let master = null;
  let queue = Promise.resolve();
  /** Operaciones fuera de la cola que usan la clave maestra; cerrar sesión las espera. */
  const inFlight = new Set();
  let closing = false;
  /** Espacios que ya aceptan la clave maestra actual. */
  const confirmed = new Set();
  let passwordStatus = { updated: [], stale: [] };
  let pendingNotices = [];

  /** Una operación de cuenta a la vez: evita sesiones mezcladas por dobles clics. */
  function exclusive(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  /** Reemplaza la clave maestra en memoria y borra la anterior. */
  function setMaster(key) {
    if (master && master !== key) wipe(master);
    master = key;
    confirmed.clear();
    passwordStatus = { updated: [], stale: [] };
    pendingNotices = [];
  }

  function startSession(email, displayName, key, remember = true) {
    account = { email, displayName: displayName ?? null, remember };
    setMaster(key);
    store.writeAccount(account);
    store.ensureSigningKey();
    chatKeys?.sessionChanged();
  }

  const session = () => ({ account: account ? { ...account } : null, unlocked: master !== null });

  function requireAccount() {
    if (!account || closing) throw new Error(NO_SESSION);
    return { accountId: accountIdFor(account.email), email: account.email, displayName: account.displayName };
  }

  /** Para crear o unirse a un espacio hace falta la clave maestra en memoria. */
  function requireUnlocked() {
    const current = requireAccount();
    if (!master) throw new Error(LOCKED);
    return { ...current, spaceKey: (origin) => spaceKeyFor(master, origin), dirKey: directoryKeyFor(master) };
  }

  /**
   * Ejecuta una tarea que usa la clave maestra fuera de la cola de la cuenta (por
   * ejemplo, terminar de crear un espacio). Cerrar sesión espera a que termine
   * antes de borrar la clave.
   */
  function withUnlocked(task) {
    const current = requireUnlocked();
    const run = Promise.resolve().then(() => task(current));
    inFlight.add(run);
    const done = () => inFlight.delete(run);
    run.then(done, done);
    return run;
  }

  async function waitForInFlight() {
    while (inFlight.size) await Promise.allSettled([...inFlight]);
  }

  /** Registro en el directorio sin bloquear: se reintenta en el próximo inicio de sesión. */
  async function registerInDirectory(email, key, space) {
    await accounts.register({ email, dirKey: directoryKeyFor(key), origin: space.workerUrl, name: space.name }).catch(() => null);
  }

  async function unregisterFromDirectory(email, key, origin) {
    await accounts.unregister({ email, dirKey: directoryKeyFor(key), origin }).catch(() => null);
  }

  /**
   * Inicia sesión en cada espacio conocido (directorio y lista local). Devuelve los
   * aciertos, los rechazos por clave, los espacios que ya no tienen a la persona y
   * el peor motivo de fallo. Sin espacios conocidos, `candidates` es 0.
   */
  async function authenticate(email, key) {
    const accountId = accountIdFor(email);
    const found = await accounts.lookup({ email, dirKey: directoryKeyFor(key) });
    const names = new Map(found.ok ? found.spaces.map((item) => [item.origin, item.name]) : []);
    for (const item of localSpaces.list(accountId)) names.set(item.workerUrl, item.name);
    const result = { candidates: names.size, succeeded: [], rejected: [], removed: [], errors: found.ok ? [] : [found], names };
    for (const origin of names.keys()) {
      let attempt;
      try {
        attempt = await spaces.login(accountId, { workerUrl: origin, email, key: spaceKeyFor(key, origin) });
      } catch {
        attempt = { ok: false, error: 'network_error' };
      }
      if (attempt.ok) {
        result.succeeded.push(attempt);
        if (!found.ok || !found.spaces.some((item) => item.origin === origin)) await registerInDirectory(email, key, attempt.space);
      } else {
        if (attempt.error === 'invalid_credentials') result.rejected.push(origin);
        if (attempt.error === 'access_revoked') result.removed.push(origin);
        result.errors.push(attempt);
      }
    }
    // La persona ya no está en esos espacios: se quitan de este equipo y del directorio.
    for (const origin of result.removed) {
      spaces.forgetRemoved(accountId, origin);
      await unregisterFromDirectory(email, key, origin);
    }
    return result;
  }

  /** Motivo único para la interfaz: bloqueo temporal, luego red, luego espacios que ya no la tienen, luego credenciales. */
  function failureFrom(errors) {
    const limited = errors.filter((item) => item.error === 'try_later');
    if (limited.length) {
      const wait = Math.max(0, ...limited.map((item) => item.retryAfterSeconds ?? 0));
      return fail('try_later', wait ? { retryAfterSeconds: wait } : {});
    }
    if (errors.length && errors.every((item) => item.error !== 'invalid_credentials' && item.error !== 'access_revoked' &&
        (item.error === 'network_error' || item.error === 'invalid_response' || item.status >= 500))) {
      return fail('network_error');
    }
    if (errors.length && errors.every((item) => item.error === 'access_revoked')) return fail('no_spaces_left');
    return fail('invalid_credentials');
  }

  /** Guarda los avisos nuevos para la interfaz; los que produjo este equipo se dan por vistos. */
  function collectNotices(accountId, items) {
    const seen = store.seenNotices(accountId);
    const own = [];
    for (const { notices = [], spaceName } of items) {
      for (const notice of notices) {
        if (seen.has(notice.id) || pendingNotices.some((item) => item.id === notice.id)) continue;
        if (notice.thisDevice) { own.push(notice.id); continue; }
        pendingNotices.push({ id: notice.id, kind: notice.kind, createdAt: notice.createdAt, by: notice.by, spaceName });
      }
    }
    pendingNotices.sort((a, b) => b.createdAt - a.createdAt);
    store.markNoticesSeen(accountId, own);
  }

  /**
   * Después de entrar con `key`: lleva esa contraseña a los espacios de este equipo
   * que todavía tienen otra, usando su dispositivo, y deja el directorio al día.
   *
   * - `confirmedOrigins`: espacios que ya la aceptan.
   * - `rejected`: espacios donde la clave no sirvió (se intenta actualizarlos).
   * - `pushToOthers`: la contraseña acaba de cambiar aquí (enlace o invitación):
   *   se intenta en todos los demás espacios de este equipo.
   * - `previousMaster`: clave anterior, si este equipo la tenía. Con ella cada espacio
   *   recibe su clave actual como prueba y se quitan las entradas viejas del directorio.
   *   Sin ella, el espacio solo acepta el cambio si este dispositivo entró ahí hace
   *   10 minutos o menos; si no, queda pendiente.
   */
  async function reconcile(email, key, { confirmedOrigins, rejected = [], pushToOthers = false, previousMaster = null, names = new Map() }) {
    const accountId = accountIdFor(email);
    for (const origin of confirmedOrigins) confirmed.add(origin);
    const local = new Map(localSpaces.list(accountId).map((item) => [item.workerUrl, item]));
    const targets = new Set(rejected);
    if (pushToOthers) for (const origin of local.keys()) targets.add(origin);
    const nameOf = (origin) => local.get(origin)?.name || names.get(origin) || new URL(origin).hostname;
    const updated = [];
    const stale = [];
    for (const origin of targets) {
      if (confirmed.has(origin)) continue;
      if (!spaces.hasDevice(accountId, origin)) {
        if (rejected.includes(origin)) stale.push({ origin, name: nameOf(origin) });
        continue;
      }
      let result;
      try {
        result = await spaces.updateCredential(accountId, origin, spaceKeyFor(key, origin),
          previousMaster ? spaceKeyFor(previousMaster, origin) : null);
      } catch {
        result = { ok: false, error: 'network_error' };
      }
      if (result.ok) {
        confirmed.add(origin);
        if (result.changed) updated.push({ origin, name: nameOf(origin) });
        await registerInDirectory(email, key, { workerUrl: origin, name: nameOf(origin) });
      } else if (result.error === 'access_revoked') {
        spaces.forgetRemoved(accountId, origin);
        await unregisterFromDirectory(email, key, origin);
      } else {
        stale.push({ origin, name: nameOf(origin) });
      }
    }
    if (previousMaster && !previousMaster.equals(key)) {
      for (const origin of confirmed) await unregisterFromDirectory(email, previousMaster, origin);
    }
    passwordStatus = {
      updated: [...passwordStatus.updated.filter((item) => !updated.some((next) => next.origin === item.origin)), ...updated],
      stale,
    };
  }

  function readCredentials(input, { strictPassword }) {
    const email = normalizeEmail(input?.email);
    const emailError = emailProblem(email);
    if (emailError) return { error: emailError };
    const passwordError = passwordProblem(input?.password);
    if (passwordError === 'invalid_password' || (strictPassword && passwordError)) return { error: passwordError };
    // Al iniciar sesión una contraseña corta no puede ser correcta: no se revela la regla.
    if (passwordError) return { error: 'invalid_credentials' };
    return { email, password: input.password };
  }

  /** Lo que queda en memoria tras entrar: avisos y la contraseña llevada a los demás espacios. */
  async function afterSignIn(email, key, result) {
    collectNotices(accountIdFor(email), result.succeeded.map((item) => ({ notices: item.notices, spaceName: item.space?.name })));
    await reconcile(email, key, {
      confirmedOrigins: result.succeeded.map((item) => item.space.workerUrl), rejected: result.rejected, names: result.names,
    });
  }

  const signIn = (input) => exclusive(async () => {
    const credentials = readCredentials(input, { strictPassword: false });
    if (credentials.error) return fail(credentials.error);
    const key = deriveMaster(credentials.email, credentials.password);
    const result = await authenticate(credentials.email, key);
    if (!result.succeeded.length) {
      wipe(key);
      return failureFrom(result.errors);
    }
    const previous = account?.email === credentials.email ? account.displayName : null;
    const displayName = result.succeeded.map((item) => item.member?.displayName).find((name) => typeof name === 'string' && name.trim());
    startSession(credentials.email, displayName?.trim().slice(0, 100) ?? previous, key, input?.remember !== false);
    await afterSignIn(credentials.email, key, result);
    return { ok: true, spaces: result.succeeded.length };
  });

  /**
   * Cuenta nueva, todavía sin espacio: el espacio se crea o se une después. Si el
   * directorio encuentra espacios con este correo y esta contraseña, la cuenta ya
   * existe y se ofrece iniciar sesión. Con otra contraseña el directorio responde
   * igual que para un correo sin cuenta, como al iniciar sesión.
   */
  const signUp = (input) => exclusive(async () => {
    const credentials = readCredentials(input, { strictPassword: true });
    if (credentials.error) return fail(credentials.error);
    const key = deriveMaster(credentials.email, credentials.password);
    const found = await accounts.lookup({ email: credentials.email, dirKey: directoryKeyFor(key) });
    if (!found.ok || found.spaces.length) {
      wipe(key);
      if (!found.ok) return fail(found.error === 'try_later' ? 'try_later' : 'network_error', found.retryAfterSeconds ? { retryAfterSeconds: found.retryAfterSeconds } : {});
      return fail('account_exists');
    }
    startSession(credentials.email, null, key);
    return { ok: true };
  });

  /** Tras reiniciar la app, vuelve a derivar la clave de la cuenta guardada. */
  const unlock = (input) => exclusive(async () => {
    if (!account) return fail('no_session');
    const passwordError = passwordProblem(input?.password);
    if (passwordError === 'invalid_password') return fail(passwordError);
    if (passwordError) return fail('invalid_credentials');
    const key = deriveMaster(account.email, input.password);
    const result = await authenticate(account.email, key);
    // Sin ningún espacio todavía no hay contra qué comprobarla: la cuenta aún no existe fuera de este equipo.
    // Pero si el directorio no respondió, no se sabe si hay espacios: aceptar cualquier contraseña
    // dejaría en memoria una clave equivocada con la que se crearía o uniría el próximo espacio.
    if (!result.succeeded.length && (result.candidates > 0 || result.errors.length)) {
      wipe(key);
      return failureFrom(result.errors);
    }
    setMaster(key);
    store.ensureSigningKey();
    chatKeys?.sessionChanged();
    await afterSignIn(account.email, key, result);
    return { ok: true };
  });

  const setProfile = (input) => exclusive(async () => {
    if (!account) return fail('no_session');
    const displayName = typeof input?.displayName === 'string' ? input.displayName.trim() : '';
    if (!displayName || displayName.length > 100) return fail('invalid_name');
    account = { ...account, displayName };
    store.writeAccount(account);
    return { ok: true, account: { ...account } };
  });

  /** Termina un alta en un espacio: el correo del espacio tiene que ser el de la cuenta. */
  async function finishEnrollment(accountId, email, key, result) {
    if (!result.ok) return fail(result.error ?? 'request_failed', result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {});
    const memberEmail = normalizeEmail(result.member?.email ?? result.email);
    if (memberEmail !== email) {
      // La clave se derivó con otro correo: este dispositivo no debe quedar registrado.
      await spaces.removeThisDevice(accountId, result.space.workerUrl);
      localSpaces.remove(accountId, result.space.key);
      return fail('email_mismatch');
    }
    await registerInDirectory(email, key, result.space);
    return { ok: true, space: result.space };
  }

  /** Clave anterior de esta cuenta, si estaba en memoria. Es una copia: la original se borra al cambiar. */
  const previousMasterFor = (email) => (account?.email === email && master ? Buffer.from(master) : null);

  /**
   * La contraseña de `space` acaba de cambiar desde este equipo: se lleva a los
   * demás espacios y se guardan los avisos de la respuesta.
   */
  async function afterPasswordSet(email, key, space, notices, previousMaster) {
    try {
      collectNotices(accountIdFor(email), [{ notices, spaceName: space.name }]);
      await reconcile(email, key, { confirmedOrigins: [space.workerUrl], pushToOthers: true, previousMaster });
    } finally {
      wipe(previousMaster);
    }
  }

  /** Cuenta nueva desde una invitación: correo, contraseña y nombre en un solo paso. */
  const acceptInvitation = (input) => exclusive(async () => {
    let invitation;
    try { invitation = parseInvitationLink(input?.link); } catch { return fail('invalid_link'); }
    const { workerUrl } = invitation;
    const credentials = readCredentials(input, { strictPassword: true });
    if (credentials.error) return fail(credentials.error);
    // La cuenta es la del correo invitado: otro correo se rechaza sin tocar el espacio.
    if (invitation.email && invitation.email !== credentials.email) return fail('email_mismatch');
    const displayName = typeof input?.displayName === 'string' ? input.displayName.trim().slice(0, 100) : '';
    const key = deriveMaster(credentials.email, credentials.password);
    const accountId = accountIdFor(credentials.email);
    const joined = await spaces.join(accountId, { invitationLink: input.link, displayName, key: spaceKeyFor(key, workerUrl), email: credentials.email });
    const result = await finishEnrollment(accountId, credentials.email, key, joined);
    if (!result.ok) {
      wipe(key);
      return result;
    }
    const previous = previousMasterFor(credentials.email);
    startSession(credentials.email, displayName || null, key);
    await afterPasswordSet(credentials.email, key, result.space, joined.notices, previous);
    return result;
  });

  /** Unirse con la cuenta de la sesión a otro espacio (canal `space:join`). */
  const joinWithSession = (input) => exclusive(async () => {
    const current = requireUnlocked();
    const { workerUrl, email } = parseInvitationLink(input?.invitationLink);
    if (email && email !== current.email) return fail('email_mismatch');
    const displayName = typeof input?.displayName === 'string' ? input.displayName.trim().slice(0, 100) : current.displayName ?? '';
    const joined = await spaces.join(current.accountId, {
      invitationLink: input.invitationLink, displayName, key: current.spaceKey(workerUrl), email: current.email,
    });
    const result = await finishEnrollment(current.accountId, current.email, master, joined);
    if (!result.ok) return result;
    confirmed.add(result.space.workerUrl);
    collectNotices(current.accountId, [{ notices: joined.notices, spaceName: result.space.name }]);
    return { ok: true, space: result.space, email: current.email };
  });

  /** Nueva contraseña con el enlace del dueño del espacio. */
  const resetPassword = (input) => exclusive(async () => {
    let link;
    try { link = parseResetLink(input?.link); } catch { return fail('invalid_link'); }
    const passwordError = passwordProblem(input?.password);
    if (passwordError) return fail(passwordError);
    const key = deriveMaster(link.email, input.password);
    const accountId = accountIdFor(link.email);
    const reset = await spaces.resetPassword(accountId, {
      workerUrl: link.workerUrl, token: link.token, key: spaceKeyFor(key, link.workerUrl), email: link.email,
    });
    const result = await finishEnrollment(accountId, link.email, key, reset);
    if (!result.ok) {
      wipe(key);
      return result;
    }
    const displayName = typeof reset.member?.displayName === 'string' && reset.member.displayName.trim()
      ? reset.member.displayName.trim().slice(0, 100) : (account?.email === link.email ? account.displayName : null);
    const previous = previousMasterFor(link.email);
    startSession(link.email, displayName, key);
    await afterPasswordSet(link.email, key, result.space, reset.notices, previous);
    return result;
  });

  /**
   * Resuelve los espacios que siguen con la contraseña anterior: con ella entra en
   * cada uno (los del directorio con la clave anterior y los pendientes), lleva la
   * nueva y quita las entradas viejas del directorio.
   */
  const updateOldPassword = (input) => exclusive(async () => {
    const current = requireUnlocked();
    const passwordError = passwordProblem(input?.password);
    if (passwordError === 'invalid_password') return fail(passwordError);
    if (passwordError) return fail('invalid_credentials');
    const key = master;
    const old = deriveMaster(current.email, input.password);
    try {
      if (old.equals(key)) return fail('same_password');
      const found = await accounts.lookup({ email: current.email, dirKey: directoryKeyFor(old) });
      if (!found.ok) return failureFrom([found]);
      const names = new Map(found.spaces.map((item) => [item.origin, item.name]));
      for (const item of passwordStatus.stale) names.set(item.origin, item.name);
      // Con una contraseña que nunca se usó, el directorio no tiene nada que mostrar.
      if (!names.size) return fail('invalid_credentials');
      const errors = [];
      const moved = [];
      const notices = [];
      for (const origin of names.keys()) {
        if (confirmed.has(origin)) { moved.push(origin); continue; }
        let attempt;
        try {
          attempt = await spaces.login(current.accountId, { workerUrl: origin, email: current.email, key: spaceKeyFor(old, origin) });
        } catch {
          attempt = { ok: false, error: 'network_error' };
        }
        if (!attempt.ok) {
          if (attempt.error === 'access_revoked') {
            spaces.forgetRemoved(current.accountId, origin);
            await unregisterFromDirectory(current.email, old, origin);
          } else {
            errors.push(attempt);
          }
          continue;
        }
        notices.push({ notices: attempt.notices, spaceName: attempt.space.name });
        moved.push(origin);
      }
      // Entró con la clave anterior: ahora se lleva la nueva a esos espacios.
      await reconcile(current.email, key, {
        confirmedOrigins: [], rejected: moved.filter((origin) => !confirmed.has(origin)), names, previousMaster: old,
      });
      // `reconcile` ya quitó del directorio las entradas con la clave anterior.
      collectNotices(current.accountId, notices);
      const remaining = [...names.keys()].filter((origin) => !confirmed.has(origin));
      passwordStatus = {
        updated: passwordStatus.updated,
        stale: remaining.map((origin) => ({ origin, name: names.get(origin) || new URL(origin).hostname })),
      };
      if (!moved.length && errors.length) return failureFrom(errors);
      return { ok: true, updated: passwordStatus.updated.length, stale: passwordStatus.stale.length };
    } finally {
      wipe(old);
    }
  });

  /** Salir de un espacio: también se quita del directorio si la clave está en memoria (si no, al próximo inicio de sesión). */
  const leaveSpace = (input) => exclusive(async () => {
    const current = requireAccount();
    const result = await spaces.leave(current.accountId, input?.key);
    if (result.ok && result.workerUrl) {
      confirmed.delete(result.workerUrl);
      if (master) await unregisterFromDirectory(current.email, master, result.workerUrl);
    }
    return result.ok ? { ok: true } : result;
  });

  /** Avisos de la cuenta y estado de la contraseña en los espacios, para mostrarlos tras entrar. */
  const notices = () => ({
    notices: pendingNotices.map((item) => ({ ...item, by: { ...item.by } })),
    passwordStatus: {
      updated: passwordStatus.updated.map(({ name }) => ({ name })),
      stale: passwordStatus.stale.map(({ name }) => ({ name })),
    },
  });

  /** «Entendido»: los avisos no se vuelven a mostrar en este equipo. Los espacios pendientes siguen. */
  const dismissNotices = () => exclusive(async () => {
    if (account) store.markNoticesSeen(accountIdFor(account.email), pendingNotices.map((item) => item.id));
    pendingNotices = [];
    passwordStatus = { updated: [], stale: passwordStatus.stale };
    return { ok: true };
  });

  /**
   * Retira este equipo de cada espacio y borra las claves locales y la sesión.
   * Espera a las operaciones en curso y después borra la clave maestra de la memoria.
   */
  const signOut = () => exclusive(async () => {
    closing = true;
    try {
      await waitForInFlight();
      if (account) {
        const accountId = accountIdFor(account.email);
        for (const space of localSpaces.list(accountId)) {
          try { await spaces.removeThisDevice(accountId, space.workerUrl); } catch { /* Se borra igual la clave local. */ }
        }
        localSpaces.clear(accountId);
        chatKeys?.signedOut(accountId);
      }
      account = null;
      store.clearAccount();
      store.clearSigningKey();
    } finally {
      setMaster(null);
      closing = false;
    }
  });

  /** Clave que envuelve la del historial privado; null si la sesión no está desbloqueada. Solo para el proceso principal. */
  const chatWrapKey = () => (master && !closing ? chatWrapKeyFor(master) : null);

  function token() {
    if (!account || closing) throw new Error(NO_SESSION);
    return store.createToken(account);
  }

  /**
   * Atestación del espacio `key` de esta cuenta (de `localSpaces`, nunca un origen que mande la interfaz) para
   * que el backend asocie una propiedad con el Worker que sirve su SDK. Vence a los 10 minutos.
   */
  function spaceAttestation(key) {
    if (!account || closing) throw new Error(NO_SESSION);
    if (typeof key !== 'string') throw new Error('Solicitud inválida.');
    const space = localSpaces.find(accountIdFor(account.email), key);
    if (!space) throw new Error('El espacio ya no está en este equipo.');
    return store.createSpaceAttestation(account, space.workerUrl);
  }

  /**
   * Al abrir la app: si la persona eligió no mantener la sesión, se cierra como al
   * pulsar «Cerrar sesión». Se hace al arrancar y no al salir, así también cubre un cierre brusco.
   */
  async function endTemporarySession() {
    if (account && account.remember === false) await signOut();
  }

  return Object.freeze({
    endTemporarySession,
    session, signIn, signUp, unlock, setProfile, acceptInvitation, joinWithSession, resetPassword, updateOldPassword, leaveSpace,
    notices, dismissNotices, signOut, token, spaceAttestation, chatWrapKey, requireAccount, requireUnlocked, withUnlocked,
    registerInDirectory: (space) => {
      const current = requireUnlocked();
      return registerInDirectory(current.email, master, space);
    },
  });
}

module.exports = { createIdentityService };
