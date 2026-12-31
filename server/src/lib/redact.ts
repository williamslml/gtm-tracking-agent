/**
 * Quita lo que parezca una credencial antes de mostrarlo, registrarlo o guardarlo. Es la única fuente de qué
 * nombre indica una: quien necesite saberlo usa `isSecretName`.
 */
import { hideEmails } from './email.js';

const HIDDEN = '[oculto]';

/** Lo que termina así es una credencial, sin importar cómo se separen las palabras (`x-amz-signature`, `sessionId`). */
const SECRET_ENDING =
  /(?:tokens?|secrets?|passwords?|passwd|contrase(?:ñ|n)as?|api_?keys?|access_?key(?:_?id)?|private_?key|authorization(?:_?code)?|code_?verifier|gtm_?auth|cookies?|session_?id|sessid|signature|credentials?)$/;
/** Demasiado cortos o comunes para buscarlos dentro de otro nombre. */
const SECRET_NAMES: ReadonlySet<string> = new Set([
  ...['auth', 'oauth', 'clave', 'csrf', 'xsrf', 'cvc', 'cvv', 'jwt', 'otp', 'pass', 'pwd', 'sid', 'sig'],
]);
/** El número de sesión de GA4 no da acceso a nada. */
const NOT_SECRET: ReadonlySet<string> = new Set(['ga_session_id', 'gasessionid']);

const plainName = (name: string) =>
  name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');
const endsAsSecret = (name: string) => SECRET_ENDING.test(name) && !NOT_SECRET.has(name);

/** Si un campo, parámetro o cabecera con este nombre lleva una credencial. */
export function isSecretName(name: string): boolean {
  const plain = plainName(name);
  return SECRET_NAMES.has(plain) || endsAsSecret(plain);
}

const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [
    /\b((?:proxy-)?authorization["'\\]*\s*[:=]\s*["'\\]*(?:[\w-]+\s+)?)(?!(?:[\w-]+\s+)?\[oculto\])[^\s"'\\]{6,}/gi,
    `$1${HIDDEN}`,
  ],
  [/\b((?:set-)?cookie:\s*)[^\s=;]+=[^\n"']*/gi, `$1${HIDDEN}`],
  [/\b(Bearer)\s+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  // «Basic Membership» es un nombre: lo codificado lleva un número, un `=` o mayúsculas en medio.
  [/\b([Bb]asic|BASIC)\s+(?=[\w.~+/-]*(?:[\d=]|[a-z][A-Z]))[\w.~+/=-]{8,}/g, `$1 ${HIDDEN}`],
  [/\b(Bearer)(?:%(?:25)*20|\+)+[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/(?:\b|(?<=%3D))ya29\.[\w-]+/g, HIDDEN],
  // El permiso y el código de autorización de Google, también como viajan en un formulario.
  [/(?:\b|(?<=%3D))1(?:\/|%(?:25)*2F){2}[\w-]{20,}/gi, HIDDEN],
  [/(?:\b|(?<=%3D))4(?:\/|%(?:25)*2F)0A[\w-]{20,}/gi, HIDDEN],
  [/\bGOCSPX-[\w-]{16,}/g, HIDDEN],
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, HIDDEN],
  // `https://usuario:clave@sitio`
  [/(:\/\/[^\s/?#:@"'<>]{0,200}:)[^\s/?#@"'<>]{1,200}(?=@)/g, `$1${HIDDEN}`],
  [/\bAIza[\w-]{30,}/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, HIDDEN],
  // «El token es …», «Invalid token …»: solo con un tramo largo de letras y números, que un nombre no lleva.
  [
    /(?<!\p{L})((?:token|clave|contrase[ñn]a|password|secreto?|api[ _-]?key)(?:\s{1,50}(?:es|is|era|was))?\s{0,50}:?\s{1,50}["'«`]?)(?=[\w.~+/=-]*[A-Za-z0-9]{16})(?=[\w.~+/=-]*\d)(?=[\w.~+/=-]*[A-Za-z])[\w.~+/=-]+/giu,
    `$1${HIDDEN}`,
  ],
  // Claves de acceso que se reconocen por su prefijo. Se exige un número para no tomar un nombre común.
  [/\b(?:whsec|ghp|gho|ghu|ghs|ghr|github_pat|glpat|shpat|xox[abprs])[_-](?=[\w-]{0,200}\d)[\w-]{8,}/g, HIDDEN],
  // Estos prefijos también empiezan nombres de eventos (`pk_evento_2024`). Una clave tiene un tramo largo sin
  // separar, mezcla mayúsculas y minúsculas, lleva un UUID o es más larga que un evento de GA4.
  [
    /\b(?:sk|pk|rk|npm)[_-](?=[\w-]{0,200}\d)(?:(?:live|test)_[A-Za-z0-9]{8,}(?![\w-])|(?=[\w-]{0,200}[A-Za-z0-9]{16})[\w-]+|(?=[\w-]{0,200}[A-Z])(?=[\w-]{0,200}[a-z])[\w-]{16,}|(?=[\w-]{0,200}[\da-f]{8}-[\da-f]{4}-)[\w-]+|[\w-]{41,})/g,
    HIDDEN,
  ],
  [/(?:\b|(?<=%3D))eyJ[\w-]+\.[\w-]+\.[\w-]*/g, HIDDEN],
];

/** `nombre=valor`, `"nombre": "valor"`, `usuario[nombre]=valor` y lo mismo codificado para una dirección. */
const PAIR =
  /(?:(?<![\p{L}\p{N}_$.-]|%(?=[\dA-F]{2}))|(?<=%(?:25)*(?:26|3F|3B|7B|5B|2C|22)))([\p{L}\p{N}_$.-]{2,200})((?:\\*["']|%(?:25)*2[27])?(?:\]|%(?:25)*5D)?\s*(?:=>(?=\s*["'])|=(?!=)|:|%(?:25)*3[AD])\s*)(\{\{[^{}\n]*\}\}(?=$|[\s&"',;)}\\])|(?:\\*["']|%(?:25)*2[27])?)/giu;
/** Hasta dónde llega el valor, según cómo empieza. */
const END: Record<string, RegExp> = {
  '"': /(?<!\\)"|\n/g,
  "'": /(?<!\\)'|\n/g,
  escaped: /\\+["']|\n/g,
  encoded: /%(?:25)*2[27]|&|\s/gi,
  encodedPair: /%(?:25)*26|[\s"'&;<>\\]/gi,
  pair: /[\s"'&;<>\\]/g,
};

function hidePairs(text: string): string {
  let result = '';
  let from = 0;
  PAIR.lastIndex = 0;
  for (let match = PAIR.exec(text); match; match = PAIR.exec(text)) {
    const [whole, name = '', separator = '', opening = ''] = match;
    const plain = plainName(name);
    // En una frase, «clave: algo» o «cookies: rechazadas» no son una credencial.
    const isInProse = /^\s*:/.test(separator) && (SECRET_NAMES.has(plain) || /cookies?$/.test(plain));
    // La variable de GTM es un nombre, no el valor.
    if (!isSecretName(name) || isInProse || opening.startsWith('{{')) continue;
    const start = match.index + whole.length;
    const kind = opening.startsWith('\\')
      ? 'escaped'
      : opening.startsWith('%')
        ? 'encoded'
        : opening || (separator.includes('%') ? 'encodedPair' : 'pair');
    const end = END[kind]!;
    end.lastIndex = start;
    const stop = end.exec(text)?.index ?? text.length;
    // `Authorization: Bearer [oculto]` ya dice qué era.
    const isDone =
      text.slice(start, stop) === HIDDEN ||
      (plain.endsWith('authorization') && /^[\w-]+\s+\[oculto\]/.test(text.slice(start, start + 60)));
    if (stop === start || isDone) continue;
    result += text.slice(from, start) + HIDDEN;
    from = stop;
    PAIR.lastIndex = stop;
  }
  return result + text.slice(from);
}

export function redactSecrets(text: string): string {
  return hidePairs(PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text));
}

/**
 * Lo mismo en un objeto. Un texto que a su vez es JSON, como el cuerpo de un envío, también se recorre.
 * `isOwn` deja pasar un valor del propio plugin, como el ID de una sesión del navegador.
 */
export function redactDeep(value: unknown, key = '', isOwn: (value: unknown) => boolean = () => false): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, key, isOwn));
  if (typeof value === 'object') {
    // Un campo de formulario llega como { name, value }, y un parámetro de GTM como { key, value }.
    const { name, key: parameter } = value as { name?: unknown; key?: unknown };
    const field = [name, parameter].find((item): item is string => typeof item === 'string' && isSecretName(item));
    return Object.fromEntries(
      Object.entries(value).map(([own, item]) => [own, redactDeep(item, field && own === 'value' ? field : own, isOwn)])
    );
  }
  if (isSecretName(key)) return isOwn(value) ? value : HIDDEN;
  if (typeof value !== 'string') return value;
  if (/^\s*[[{]/.test(value)) {
    try {
      return JSON.stringify(redactDeep(JSON.parse(value), '', isOwn));
    } catch {
      // No era JSON: se limpia como texto.
    }
  }
  return redactSecrets(value);
}

/** Un informe se comparte: sin credenciales ni correos. */
export const cleanForReport = (text: string): string => hideEmails(redactSecrets(text));
