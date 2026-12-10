const { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { emailProblem, normalizeEmail, signSessionToken, signSpaceAttestation } = require('./identity-crypto.cjs');

/**
 * Datos de la cuenta en `GTM_AGENT_DATA_DIR/identity/`:
 * - `current.json`: correo, nombre y si la sesión se mantiene al cerrar la app, sin secretos.
 * - `session-key.bin`: clave privada Ed25519 que firma el token local, cifrada con safeStorage.
 * - `session-public.jwk`: su clave pública, la que lee el backend local para verificar el token.
 * - `seen-notices.json`: por cuenta, los avisos de la cuenta que ya se mostraron en este
 *   equipo (solo sus identificadores). Se conserva al cerrar sesión para no repetirlos.
 */
function createIdentityStore({ dataDirectory, safeStorage }) {
  const folder = path.join(dataDirectory, 'identity');
  const currentFile = path.join(folder, 'current.json');
  const privateFile = path.join(folder, 'session-key.bin');
  const publicFile = path.join(folder, 'session-public.jwk');
  const seenFile = path.join(folder, 'seen-notices.json');
  let signingKey = null;

  function writeAtomic(file, content) {
    mkdirSync(folder, { recursive: true });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, content, { mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }

  function removeFile(file) {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  /** Sesión guardada, o null si no hay una válida. */
  function readAccount() {
    let value;
    try { value = JSON.parse(readFileSync(currentFile, 'utf8')); } catch { return null; }
    const email = normalizeEmail(value?.email);
    if (!email || emailProblem(email) === 'invalid_email') return null;
    const displayName = typeof value.displayName === 'string' && value.displayName.trim()
      ? value.displayName.trim().slice(0, 100) : null;
    // Sin el dato (sesiones anteriores), se mantiene: es lo esperado al abrir la app.
    return { email, displayName, remember: value.remember !== false };
  }

  const writeAccount = ({ email, displayName, remember = true }) =>
    writeAtomic(currentFile, JSON.stringify({ email, displayName: displayName ?? null, remember: remember !== false }, null, 2));
  const clearAccount = () => removeFile(currentFile);

  function publicJwk(privateKey) {
    const { x } = createPublicKey(privateKey).export({ format: 'jwk' });
    return { kty: 'OKP', crv: 'Ed25519', x };
  }

  /** Crea el par si falta y deja la clave pública al día para el backend. */
  function ensureSigningKey() {
    if (signingKey) return signingKey;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('No se pueden proteger las credenciales en este equipo.');
    let privateKey = null;
    try {
      const encrypted = readFileSync(privateFile);
      if (encrypted.length <= 8192) {
        const candidate = createPrivateKey(safeStorage.decryptString(encrypted));
        if (candidate.asymmetricKeyType === 'ed25519') privateKey = candidate;
      }
    } catch { /* No existe o no se puede abrir: se crea otra. */ }
    if (!privateKey) {
      ({ privateKey } = generateKeyPairSync('ed25519'));
      writeAtomic(privateFile, safeStorage.encryptString(privateKey.export({ type: 'pkcs8', format: 'pem' })));
    }
    const jwk = JSON.stringify(publicJwk(privateKey));
    let stored = null;
    try { stored = readFileSync(publicFile, 'utf8'); } catch { /* Se escribe abajo. */ }
    if (stored !== jwk) writeAtomic(publicFile, jwk);
    signingKey = privateKey;
    return signingKey;
  }

  const createToken = (account) => signSessionToken(ensureSigningKey(), account);
  const createSpaceAttestation = (account, spaceOrigin) => signSpaceAttestation(ensureSigningKey(), account, spaceOrigin);

  /** Al cerrar sesión: sin claves locales, los tokens emitidos dejan de valer. */
  function clearSigningKey() {
    signingKey = null;
    removeFile(privateFile);
    removeFile(publicFile);
  }

  function readSeen() {
    try {
      const value = JSON.parse(readFileSync(seenFile, 'utf8'));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }

  /** Identificadores de avisos ya mostrados en este equipo para la cuenta. */
  function seenNotices(accountId) {
    const list = readSeen()[accountId];
    return new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);
  }

  /** Recuerda los avisos mostrados (los últimos 200 por cuenta). */
  function markNoticesSeen(accountId, ids) {
    if (!ids.length) return;
    const all = readSeen();
    const merged = [...new Set([...(Array.isArray(all[accountId]) ? all[accountId] : []), ...ids])].slice(-200);
    writeAtomic(seenFile, JSON.stringify({ ...all, [accountId]: merged }));
  }

  return Object.freeze({
    readAccount, writeAccount, clearAccount, ensureSigningKey, createToken, createSpaceAttestation, clearSigningKey, seenNotices, markNoticesSeen, folder,
  });
}

module.exports = { createIdentityStore };
