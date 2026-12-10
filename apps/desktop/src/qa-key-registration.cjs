const { createHash, createPrivateKey, createPublicKey } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

/** Mismo archivo que crea el backend local (`apps/backend/src/browser/qa-signing-key.ts`). */
const QA_SIGNING_KEY_FILE = 'qa-signing-key.pem';

/**
 * Registro de la clave pública de QA de este equipo en el Worker de un espacio (`PUT /v1/qa/keys`). El backend
 * local firma con ella los enlaces de QA manual y de selección visual, y el Worker verifica en público
 * (docs/ARCHITECTURE.md 7.9 y 7.10).
 *
 * La clave pública sale del archivo del backend en la carpeta de datos, nunca de la interfaz: así la ventana no
 * puede registrar una clave ajena a nombre de la persona. La privada solo se lee para derivar la pública, no sale
 * de este proceso y nunca se registra en logs.
 */
function createQaKeyRegistration({ dataDirectory, client, directory }) {
  function readPublicKey() {
    let pem;
    try {
      pem = readFileSync(path.join(dataDirectory, QA_SIGNING_KEY_FILE), 'utf8');
    } catch {
      return null;
    }
    try {
      const privateKey = createPrivateKey(pem);
      if (privateKey.asymmetricKeyType !== 'ed25519') return null;
      const raw = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x ?? '', 'base64url');
      if (raw.length !== 32) return null;
      return {
        keyId: createHash('sha256').update(raw).digest().subarray(0, 16).toString('base64url'),
        publicKey: raw.toString('base64url'),
      };
    } catch {
      return null;
    }
  }

  /** `{ ok: true, keyId }` o `{ ok: false, error }`. Nunca lanza por un fallo del espacio. */
  async function register(accountId, key) {
    const space = typeof key === 'string' ? directory.find(accountId, key) : null;
    if (!space) throw new Error('El espacio ya no está en este equipo.');
    const current = readPublicKey();
    if (!current) return { ok: false, error: 'qa_key_unavailable' };
    const result = await client.request({
      accountId, origin: space.workerUrl, method: 'PUT', path: '/v1/qa/keys', body: current,
    });
    return result.ok ? { ok: true, keyId: current.keyId } : { ok: false, error: result.error };
  }

  return Object.freeze({ register, readPublicKey });
}

module.exports = { createQaKeyRegistration, QA_SIGNING_KEY_FILE };
