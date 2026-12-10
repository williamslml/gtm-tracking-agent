const { createHash, createHmac, sign } = require('node:crypto');
// Argon2id en JavaScript (RFC 9106): Electron usa BoringSSL y `crypto.argon2Sync` no existe ahí.
// El resultado es idéntico al de OpenSSL con los mismos parámetros.
const { argon2id } = require('@noble/hashes/argon2.js');
const { normalizeWorkerOrigin } = require('./space-url.cjs');
const { emailProblem, normalizeEmail: normalizeSharedEmail } = require('./shared/email-rules.cjs');

/**
 * Reglas y cálculos de la cuenta, sin estado ni acceso a disco: los usan el
 * proceso principal y sus pruebas. La contraseña y la clave maestra nunca salen
 * de aquí hacia el disco ni hacia la interfaz.
 */

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 1024;
const TOKEN_LIFETIME_SECONDS = 600;
const TOKEN_ISSUER = 'gtm-agent-desktop';

const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key, value) => createHmac('sha256', key).update(value, 'utf8').digest('base64url');

/**
 * Correo normalizado (NFC, minúsculas, dominio en ASCII) o '' si no es válido. La
 * regla es la de `shared/email-rules.cjs`, igual en el espacio, el directorio y la
 * interfaz: el correo es la sal de la clave maestra. `emailProblem` es de ese módulo.
 */
const normalizeEmail = (value) => normalizeSharedEmail(value) ?? '';

function passwordProblem(password) {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) return 'invalid_password';
  return password.length < MIN_PASSWORD_LENGTH ? 'password_too_short' : null;
}

/** Identidad local de la cuenta: reemplaza al identificador del proveedor anterior. */
const accountIdFor = (email) => sha256Hex(email);

/** Clave maestra de la cuenta. Recibe el correo ya normalizado. */
function deriveMaster(email, password) {
  const nonce = createHash('sha256').update(`relay-account-v1:${email}`, 'utf8').digest().subarray(0, 16);
  const message = Buffer.from(password, 'utf8');
  try {
    return Buffer.from(argon2id(message, nonce, { m: 19456, t: 2, p: 1, dkLen: 32 }));
  } finally {
    // La copia de la contraseña no queda en memoria (el texto original no se puede borrar).
    message.fill(0);
  }
}

/** Borra una clave en memoria. Las claves en texto (base64url) no se pueden borrar: se sueltan. */
function wipe(buffer) {
  if (Buffer.isBuffer(buffer)) buffer.fill(0);
}

/** Clave que se entrega a un espacio. Cada Worker recibe una distinta. */
const spaceKeyFor = (master, origin) => hmac(master, `space:${normalizeWorkerOrigin(origin)}`);
const directoryKeyFor = (master) => hmac(master, 'directory');
/** Clave que envuelve la clave de datos del historial de chat privado (bytes, nunca sale del proceso principal). */
const chatWrapKeyFor = (master) => createHmac('sha256', master).update('chats-wrap', 'utf8').digest();

/** Token local para el backend de este equipo (Ed25519, vence a los 10 minutos). */
function signSessionToken(privateKey, { email, displayName }, now = Math.floor(Date.now() / 1000)) {
  const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const header = encode({ alg: 'EdDSA', typ: 'gtm-agent-local+jwt' });
  const payload = encode({
    iss: TOKEN_ISSUER, sub: accountIdFor(email), email, name: displayName || null, iat: now, exp: now + TOKEN_LIFETIME_SECONDS,
  });
  const input = `${header}.${payload}`;
  return `${input}.${sign(null, Buffer.from(input, 'utf8'), privateKey).toString('base64url')}`;
}

/**
 * Atestación de un espacio (`typ: gtm-agent-space+jwt`): la misma clave y el mismo formato que la sesión, pero de otro
 * tipo (el backend no acepta una por la otra) y con `spc`, el origen del Worker de un espacio que la persona tiene
 * en este equipo. El backend la usa para asociar una propiedad con el espacio que sirve su SDK
 * (`apps/backend/src/gtm/sdk-space-routes.ts`); el origen nunca viene de la interfaz ni del modelo.
 */
function signSpaceAttestation(privateKey, { email }, spaceOrigin, now = Math.floor(Date.now() / 1000)) {
  const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  const header = encode({ alg: 'EdDSA', typ: 'gtm-agent-space+jwt' });
  const payload = encode({
    iss: TOKEN_ISSUER, sub: accountIdFor(email), email, spc: normalizeWorkerOrigin(spaceOrigin), iat: now, exp: now + TOKEN_LIFETIME_SECONDS,
  });
  const input = `${header}.${payload}`;
  return `${input}.${sign(null, Buffer.from(input, 'utf8'), privateKey).toString('base64url')}`;
}

module.exports = {
  MIN_PASSWORD_LENGTH, TOKEN_LIFETIME_SECONDS,
  normalizeEmail, emailProblem, passwordProblem, accountIdFor, deriveMaster, spaceKeyFor, directoryKeyFor, chatWrapKeyFor,
  signSessionToken, signSpaceAttestation, wipe,
};
