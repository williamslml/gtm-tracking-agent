/** Quita de un texto lo que parezca una credencial, antes de mostrarlo o registrarlo. */
const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 [oculto]'],
  [/\bya29\.[\w-]+/g, '[oculto]'],
  // Claves de acceso que se reconocen por su prefijo. Se exige un número para no tomar un nombre común.
  [
    /\b(?:sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|glpat|npm|shpat|xox[abprs])[_-](?=[\w-]*\d)[\w-]{8,}/g,
    '[oculto]',
  ],
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[oculto]'],
  [
    /((?:access_token|refresh_token|id_token|client_secret|code_verifier|authorizationCode|gtm_auth|api_key|apikey|passwd|password|token)["']?\s*(?:[=:]|%3D)\s*["']?)[^\s"'&,}%]+/gi,
    '$1[oculto]',
  ],
];

export function redactSecrets(text: string): string {
  return PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

const SECRET_KEY =
  /(tokens?|secrets?|passwords?|passwd|api[_-]?keys?|authorization([_-]?code)?|code_verifier|gtm_auth|cookies?)$/i;

/** Lo mismo en un objeto. Un texto que a su vez es JSON, como el cuerpo de un envío, también se recorre. */
export function redactDeep(value: unknown, key = ''): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, key));
  if (typeof value === 'object') {
    const { name: field } = value as { name?: unknown };
    // Un campo de formulario llega como { name, value }.
    const isSecretField = typeof field === 'string' && SECRET_KEY.test(field);
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        redactDeep(item, isSecretField && name === 'value' ? String(field) : name),
      ])
    );
  }
  if (SECRET_KEY.test(key)) return '[oculto]';
  if (typeof value !== 'string') return value;
  if (/^\s*[[{]/.test(value)) {
    try {
      return JSON.stringify(redactDeep(JSON.parse(value)));
    } catch {
      // No era JSON: se limpia como texto.
    }
  }
  return redactSecrets(value);
}

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

/** Un informe se comparte: sin credenciales ni correos. */
export const cleanForReport = (text: string): string => redactSecrets(text).replace(EMAIL, '[correo]');
