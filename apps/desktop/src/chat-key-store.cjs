const { createHash, randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { KEY_BYTES } = require('./chat-crypto.cjs');
const { normalizeWorkerOrigin } = require('./space-url.cjs');

/**
 * Copia local de la clave de datos del historial, por cuenta, cifrada con
 * safeStorage en `identities/<hash>/chat-key.bin`. Permite sincronizar tras
 * reiniciar con la sesión guardada sin volver a pedir la contraseña. Se borra al
 * cerrar sesión.
 */
function createChatKeyStore({ dataDirectory, safeStorage }) {
  const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

  function location(accountId) {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 128) throw new Error('Identidad inválida.');
    return path.join(dataDirectory, 'identities', sha256Hex(accountId), 'chat-key.bin');
  }

  function ensureProtection() {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('No se pueden proteger las credenciales en este equipo.');
  }

  /** `{ origin, dataKey, syncId, notice }` o null si no hay una copia válida. */
  function read(accountId) {
    const file = location(accountId);
    ensureProtection();
    let value;
    try {
      const encrypted = readFileSync(file);
      if (encrypted.length > 16384) return null;
      value = JSON.parse(safeStorage.decryptString(encrypted));
    } catch {
      return null;
    }
    const dataKey = typeof value?.key === 'string' ? Buffer.from(value.key, 'base64url') : null;
    if (!dataKey || dataKey.length !== KEY_BYTES || typeof value.syncId !== 'string') return null;
    let origin;
    try { origin = normalizeWorkerOrigin(value.origin); } catch { return null; }
    return { origin, dataKey, syncId: value.syncId, notice: value.notice === 'history_reset' ? 'history_reset' : null };
  }

  function write(accountId, { origin, dataKey, syncId, notice = null }) {
    ensureProtection();
    const file = location(accountId);
    const content = JSON.stringify({ origin: normalizeWorkerOrigin(origin), key: dataKey.toString('base64url'), syncId, notice });
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, safeStorage.encryptString(content), { mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }

  function clear(accountId) {
    try { unlinkSync(location(accountId)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return Object.freeze({ read, write, clear });
}

module.exports = { createChatKeyStore };
