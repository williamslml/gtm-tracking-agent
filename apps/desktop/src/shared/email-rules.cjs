/**
 * Reglas del correo de las cuentas de GTM Tracking Agent: normalización y proveedores personales.
 *
 * FUENTE ÚNICA. Las copias de cada app se generan con `npm run sync:account-rules`
 * (`scripts/sync-account-rules.cjs`) y `apps/backend/tests/account-rules-copies.test.ts`
 * falla si alguna difiere:
 * - apps/cloudflare/src/shared/email-rules.js (Worker del espacio)
 * - apps/directory/src/shared/email-rules.js (directorio)
 * - apps/frontend/lib/shared/email-rules.js (interfaz)
 * - apps/desktop/src/shared/email-rules.cjs (proceso principal, la misma lógica en CommonJS)
 * Edita solo este archivo.
 *
 * Normalización: sin espacios a los lados, Unicode NFC, minúsculas y el dominio
 * en ASCII (IDN a punycode, `xn--…`). El correo normalizado es la sal de la clave
 * de la cuenta y la identidad en cada espacio y en el directorio: tiene que salir
 * idéntico en todos lados.
 */

const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
/** Más que esto no puede ser un correo: se descarta antes de procesarlo. */
const MAX_INPUT_LENGTH = 1024;

/**
 * Marcas de correo personal gratuito. Se bloquean con cualquier dominio de nivel
 * superior o de país (`hotmail.es`, `yahoo.com.mx`, `outlook.co.uk`…) y en sus
 * subdominios (`mail.yahoo.com`). Gmail (`gmail.com`, `googlemail.com`) sí se acepta.
 */
const PERSONAL_EMAIL_BRANDS = Object.freeze([
  '126', '163', 'aol', 'fastmail', 'gmx', 'hotmail', 'hushmail', 'icloud', 'inbox', 'live', 'mail', 'msn', 'outlook',
  'protonmail', 'qq', 'rocketmail', 'tuta', 'tutamail', 'tutanota', 'yahoo', 'yandex', 'ymail', 'zoho', 'zohomail',
]);

/**
 * Dominios personales cuyo nombre es demasiado común para bloquearlo como marca
 * (`me`, `mac`, `hey`, `proton`…): se bloquean exactos y con sus subdominios.
 */
const PERSONAL_EMAIL_DOMAINS = Object.freeze(['hey.com', 'mac.com', 'me.com', 'pm.me', 'proton.me', 'ya.ru']);

const BRANDS = new Set(PERSONAL_EMAIL_BRANDS);
/** Segundo nivel habitual de los dominios de país (`com.mx`, `co.uk`, `gob.pe`…). */
const COUNTRY_SECOND_LEVELS = new Set(['ac', 'co', 'com', 'edu', 'go', 'gob', 'gov', 'gv', 'ltd', 'ne', 'net', 'nic', 'nom', 'or', 'org', 'plc', 'sch']);

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
// Espacios, caracteres de control y los que cambian cómo se lee una dirección web.
// eslint-disable-next-line no-control-regex
const NOT_IN_DOMAIN = /[\s\u0000-\u001f\u007f-\u009f%/\\?#@:[\]<>^|"'`{}]/u;
// eslint-disable-next-line no-control-regex
const NOT_IN_LOCAL = /[\s\u0000-\u001f\u007f-\u009f@]/u;

/** Dominio en ASCII (punycode para los internacionales), o null si no es un dominio válido. */
function toAsciiDomain(domain) {
  if (!domain || NOT_IN_DOMAIN.test(domain)) return null;
  let hostname;
  try {
    // El analizador de direcciones web aplica UTS #46: el mismo en el Worker, Node y el navegador.
    hostname = new URL(`http://${domain}/`).hostname;
  } catch {
    return null;
  }
  if (hostname.length > 253) return null;
  const labels = hostname.split('.');
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label)) || !TOP_LEVEL.test(labels[labels.length - 1])) return null;
  return hostname;
}

/** Correo normalizado, o null si no es un correo válido. */
function normalizeEmail(value) {
  if (typeof value !== 'string' || value.length > MAX_INPUT_LENGTH) return null;
  const text = value.trim().normalize('NFC').toLowerCase().normalize('NFC');
  const at = text.lastIndexOf('@');
  if (at < 1) return null;
  const local = text.slice(0, at);
  if (local.length > MAX_LOCAL_LENGTH || NOT_IN_LOCAL.test(local)) return null;
  const domain = toAsciiDomain(text.slice(at + 1));
  if (!domain) return null;
  const email = `${local}@${domain}`;
  return email.length <= MAX_EMAIL_LENGTH ? email : null;
}

/** Lo que queda a la derecha de la marca es un dominio de nivel superior o de país. */
function isPublicSuffix(labels) {
  if (labels.length === 1) return true;
  return labels.length === 2 && COUNTRY_SECOND_LEVELS.has(labels[0]) && /^[a-z]{2}$/.test(labels[1]);
}

/** Recibe el dominio ya normalizado (ASCII y en minúsculas). */
function isPersonalEmailDomain(domain) {
  if (typeof domain !== 'string' || !domain) return false;
  if (PERSONAL_EMAIL_DOMAINS.some((exact) => domain === exact || domain.endsWith(`.${exact}`))) return true;
  const labels = domain.split('.');
  for (let index = 0; index < labels.length - 1; index++) {
    if (BRANDS.has(labels[index]) && isPublicSuffix(labels.slice(index + 1))) return true;
  }
  return false;
}

/** `null` si el correo sirve para una cuenta; si no, el código de error. Acepta el texto sin normalizar. */
function emailProblem(value) {
  const email = normalizeEmail(value);
  if (!email) return 'invalid_email';
  return isPersonalEmailDomain(email.slice(email.lastIndexOf('@') + 1)) ? 'email_domain_not_allowed' : null;
}

module.exports = { MAX_EMAIL_LENGTH, PERSONAL_EMAIL_BRANDS, PERSONAL_EMAIL_DOMAINS, normalizeEmail, isPersonalEmailDomain, emailProblem };
