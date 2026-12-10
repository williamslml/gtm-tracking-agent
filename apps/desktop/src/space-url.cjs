// Validación única de direcciones de espacios y de los enlaces de la aplicación.
const { normalizeEmail } = require('./shared/email-rules.cjs');

const INVALID_SPACE = 'La dirección del espacio no es válida.';
const INVALID_LINK = 'El enlace de invitación no es válido.';
const INVALID_RESET_LINK = 'El enlace para restablecer la contraseña no es válido.';

function normalizeWorkerOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(INVALID_SPACE); }
  if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)+workers\.dev$/i.test(url.hostname) ||
      url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) throw new Error(INVALID_SPACE);
  return url.origin;
}

/** Protocolo de los enlaces de la aplicación. `relay-app:` es el del nombre anterior: se sigue aceptando para los enlaces ya enviados. */
const APP_PROTOCOL = 'gtm-tracking-agent';
const LEGACY_APP_PROTOCOL = 'relay-app';
const ACCEPTED_PROTOCOLS = [`${APP_PROTOCOL}:`, `${LEGACY_APP_PROTOCOL}:`];

/** Enlace `gtm-tracking-agent://<host>?...`: cada parámetro obligatorio una vez, los opcionales como mucho una vez y nada más. */
function parseAppLink(value, host, keys, message, optional = []) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error(message);
  let link;
  try { link = new URL(value.trim()); } catch { throw new Error(message); }
  if (!ACCEPTED_PROTOCOLS.includes(link.protocol) || link.hostname !== host || link.username || link.password || link.port ||
      (link.pathname !== '' && link.pathname !== '/') || link.hash ||
      keys.some((key) => link.searchParams.getAll(key).length !== 1) ||
      optional.some((key) => link.searchParams.getAll(key).length > 1) ||
      [...link.searchParams.keys()].some((key) => !keys.includes(key) && !optional.includes(key))) throw new Error(message);
  const token = link.searchParams.get('token');
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new Error(message);
  let workerUrl;
  try { workerUrl = normalizeWorkerOrigin(link.searchParams.get('space')); } catch { throw new Error(message); }
  return { workerUrl, token, params: link.searchParams };
}

function linkEmail(value, message) {
  const email = normalizeEmail(value);
  if (!email) throw new Error(message);
  return email;
}

/** `email` es opcional: el de la invitación, para mostrarlo y comprobarlo antes de aceptar. */
function parseInvitationLink(value) {
  const { workerUrl, token, params } = parseAppLink(value, 'invite', ['space', 'token'], INVALID_LINK, ['email']);
  return { workerUrl, token, email: params.has('email') ? linkEmail(params.get('email'), INVALID_LINK) : null };
}

/** Lleva el correo porque la clave del espacio se deriva de correo y contraseña. */
function parseResetLink(value) {
  const { workerUrl, token, params } = parseAppLink(value, 'reset', ['space', 'token', 'email'], INVALID_RESET_LINK);
  return { workerUrl, token, email: linkEmail(params.get('email'), INVALID_RESET_LINK) };
}

function createResetLink(workerUrl, token, email) {
  const link = new URL(`${APP_PROTOCOL}://reset`);
  link.searchParams.set('space', normalizeWorkerOrigin(workerUrl));
  link.searchParams.set('token', token);
  link.searchParams.set('email', email);
  const value = link.toString();
  parseResetLink(value);
  return value;
}

/** Cualquier enlace que la aplicación sabe abrir: invitación o restablecimiento. */
function isAppLink(value) {
  for (const parse of [parseInvitationLink, parseResetLink]) {
    try { parse(value); return true; } catch { /* Probar el siguiente formato. */ }
  }
  return false;
}

module.exports = { APP_PROTOCOL, LEGACY_APP_PROTOCOL, normalizeWorkerOrigin, parseInvitationLink, parseResetLink, createResetLink, isAppLink };
