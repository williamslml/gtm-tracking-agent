const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { normalizeWorkerOrigin } = require('./space-url.cjs');

const PROOF_TYPE = 'gtm-agent-request+jwt';
/** Tipo que esperan los servicios anteriores a la versión 6 (nombre anterior del producto). */
const LEGACY_PROOF_TYPE = 'relay-request+jwt';

// Igual que el Worker: 272 KiB en general; una conversación cifrada del historial privado llega a ~700 KiB.
const MAX_BODY_BYTES = 720 * 1024;

/**
 * Clave P-256 de este dispositivo, una por cuenta y por espacio, cifrada con
 * la protección de Windows. Solo vive en el proceso principal: nunca exponer la
 * clave privada ni una firma genérica por IPC.
 */
function createSpaceProofKeys({ dataDirectory, safeStorage }) {
  const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const sha256Base64Url = (value) => createHash('sha256').update(value).digest('base64url');

  function location(accountId, origin) {
    if (typeof accountId !== 'string' || !accountId || accountId.length > 128) throw new Error('Identidad inválida.');
    const normalized = normalizeWorkerOrigin(origin);
    const file = path.join(dataDirectory, 'identities', sha256Hex(accountId), 'space-keys', `${sha256Hex(normalized)}.bin`);
    return { file, origin: normalized };
  }

  function ensureProtection() {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('No se pueden proteger las credenciales en este equipo.');
  }

  function describe(privateKey, origin) {
    if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('La clave del espacio no es válida.');
    }
    const { x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
    const jwk = { kty: 'EC', crv: 'P-256', x, y };
    // Huella RFC 7638: miembros obligatorios en orden alfabético.
    const deviceId = sha256Base64Url(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x, y }));
    return { privateKey, jwk, deviceId, origin };
  }

  function read(accountId, spaceOrigin) {
    const { file, origin } = location(accountId, spaceOrigin);
    ensureProtection();
    try {
      const encrypted = readFileSync(file);
      if (encrypted.length > 16384) throw new Error('invalid');
      return describe(createPrivateKey(safeStorage.decryptString(encrypted)), origin);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('No se pudo abrir la clave del espacio.');
    }
  }

  /** Solo las altas (crear espacio o aceptar una invitación) generan claves. */
  function ensureKey(accountId, spaceOrigin) {
    const existing = read(accountId, spaceOrigin);
    if (existing) return existing.deviceId;
    const { file, origin } = location(accountId, spaceOrigin);
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, safeStorage.encryptString(privateKey.export({ type: 'pkcs8', format: 'pem' })), { mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
    return describe(privateKey, origin).deviceId;
  }

  /** `legacy`: formato de los espacios anteriores a la versión 6 del servicio (nombre anterior del producto). */
  function createRequestProof(accountId, spaceOrigin, requestUrl, method, body, { legacy = false } = {}) {
    const key = read(accountId, spaceOrigin);
    if (!key) throw new Error('Este equipo no está registrado en el espacio. Pide una nueva invitación.');
    let target;
    try { target = new URL(requestUrl); } catch { throw new Error('Solicitud inválida.'); }
    if (target.origin !== key.origin || target.username || target.password || target.hash ||
        !target.pathname.startsWith('/v1/') || !['GET', 'POST', 'PUT', 'DELETE'].includes(method) ||
        !Buffer.isBuffer(body) || body.length > MAX_BODY_BYTES) throw new Error('Solicitud inválida.');
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ typ: legacy ? LEGACY_PROOF_TYPE : PROOF_TYPE, alg: 'ES256', jwk: key.jwk });
    const payload = encode({ iss: key.deviceId, aud: key.origin, htm: method, htu: target.href,
      body: sha256Base64Url(body), iat: now, exp: now + 90, jti: randomBytes(32).toString('base64url') });
    const input = `${header}.${payload}`;
    const signature = sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${input}.${signature}`;
  }

  /** Identificador del dispositivo en ese espacio, o null si aún no tiene clave. */
  const deviceId = (accountId, spaceOrigin) => read(accountId, spaceOrigin)?.deviceId ?? null;

  function remove(accountId, spaceOrigin) {
    try { unlinkSync(location(accountId, spaceOrigin).file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  return Object.freeze({ ensureKey, deviceId, createRequestProof, remove });
}

module.exports = { createSpaceProofKeys };
