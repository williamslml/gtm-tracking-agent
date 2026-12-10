const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require('node:crypto');
const { gunzipSync, gzipSync } = require('node:zlib');

/**
 * Cifrado del historial de chat privado, sin estado ni acceso a disco. Solo lo
 * usa el proceso principal: la clave de datos nunca llega a la interfaz ni al Worker.
 *
 * - Clave de datos: 32 bytes aleatorios por cuenta.
 * - Clave envuelta: AES-256-GCM con la clave que se deriva de la contraseña
 *   (`chatWrapKeyFor`), formato `0x01 | nonce(12) | cifrado(32) | etiqueta(16)` en base64url.
 * - Conversación: JSON comprimido con gzip y cifrado con AES-256-GCM, nonce
 *   aleatorio de 12 bytes y el identificador de la conversación como dato
 *   autenticado; formato `0x01 | nonce(12) | cifrado | etiqueta(16)` en base64url.
 */
const FORMAT_VERSION = 0x01;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_AAD = Buffer.from('gtm-agent-chat-key-v1', 'utf8');
/** Etiqueta con la que se envolvieron las claves antes del cambio de nombre del producto. Solo para abrirlas. */
const LEGACY_KEY_AAD = Buffer.from('relay-chat-key-v1', 'utf8');
/** Tope al descomprimir: evita que un contenido alterado agote la memoria. */
const MAX_PLAINTEXT_BYTES = 32 * 1024 * 1024;

function assertKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new Error('Clave inválida.');
}

function seal(key, plaintext, aad) {
  assertKey(key);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT_VERSION]), nonce, body, cipher.getAuthTag()]).toString('base64url');
}

function open(key, sealed, aad) {
  assertKey(key);
  if (typeof sealed !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sealed)) throw new Error('Contenido cifrado inválido.');
  const bytes = Buffer.from(sealed, 'base64url');
  if (bytes.length < 1 + NONCE_BYTES + TAG_BYTES || bytes[0] !== FORMAT_VERSION) throw new Error('Contenido cifrado inválido.');
  const nonce = bytes.subarray(1, 1 + NONCE_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(bytes.subarray(1 + NONCE_BYTES, bytes.length - TAG_BYTES)), decipher.final()]);
}

const generateDataKey = () => randomBytes(KEY_BYTES);
const wrapDataKey = (wrapKey, dataKey) => {
  assertKey(dataKey);
  return seal(wrapKey, dataKey, KEY_AAD);
};

function unwrapDataKey(wrapKey, wrapped) {
  let dataKey;
  try {
    dataKey = open(wrapKey, wrapped, KEY_AAD);
  } catch (error) {
    // Clave envuelta antes del cambio de nombre: la etiqueta es parte de lo autenticado, así que se prueba la anterior.
    // Cualquier otro contenido alterado sigue fallando con las dos.
    try { dataKey = open(wrapKey, wrapped, LEGACY_KEY_AAD); } catch { throw error; }
  }
  assertKey(dataKey);
  return dataKey;
}

/**
 * Identificador de la copia sincronizada: cambia si cambia la clave de datos, el
 * espacio donde se guarda o la clave guardada en el Worker. La interfaz lo usa
 * para saber cuándo volver a pedir todo y volver a subir lo suyo.
 */
const syncIdFor = (dataKey, origin, keyUpdatedAt) =>
  createHmac('sha256', dataKey).update(`sync:${origin}:${keyUpdatedAt}`, 'utf8').digest('base64url').slice(0, 22);

const conversationAad = (id) => Buffer.from(String(id), 'utf8');

function encryptConversation(dataKey, id, conversation) {
  const plaintext = gzipSync(Buffer.from(JSON.stringify(conversation), 'utf8'));
  return seal(dataKey, plaintext, conversationAad(id));
}

/** Devuelve la conversación o lanza si no corresponde a esa clave o a ese identificador. */
function decryptConversation(dataKey, id, ciphertext) {
  const plaintext = gunzipSync(open(dataKey, ciphertext, conversationAad(id)), { maxOutputLength: MAX_PLAINTEXT_BYTES });
  const value = JSON.parse(plaintext.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.id !== id) throw new Error('Conversación inválida.');
  return value;
}

module.exports = {
  KEY_BYTES, generateDataKey, wrapDataKey, unwrapDataKey, syncIdFor, encryptConversation, decryptConversation,
};
