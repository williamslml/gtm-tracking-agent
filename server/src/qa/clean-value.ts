/** Un dato que salió del sitio, antes de guardarlo o mostrarlo: sin credenciales ni datos personales. */
import type { QASuiteResult } from '../browser/types.js';
import { fixedPersonalData } from '../gtm/personal-data.js';
import { hasEmail } from '../lib/email.js';
import { cleanForReport as cleanText, isSecretName, redactDeep } from '../lib/redact.js';

export type Value = string | number | boolean;

/** Cada dato se juzga por el nombre de su campo (`ep.email`, `ud[ph]`) y por la forma de su valor. */
export function cleanValue(key: string, value: Value): Value {
  // De una dirección se oculta lo que lleva, no la dirección entera.
  if (typeof value === 'string' && /^(https?:\/\/|\/(?!\/))\S*$/i.test(value)) return cleanText(cleanPage(value));
  const field =
    key
      .split(/[.[\]]+/)
      .filter(Boolean)
      .at(-1) ?? '';
  // El usuario y el título de la página que manda GA4 pueden nombrar a una persona.
  if (value !== '' && (field === 'user_id' || field === 'page_title')) return '[oculto]';
  if (fixedPersonalData({ parameter: [{ key: field, value: String(value) }] }).length > 0) return '[oculto]';
  const clean = redactDeep(value, field) as Value;
  return typeof clean === 'string' ? cleanText(clean) : clean;
}

/** Una dirección dentro de otra viaja codificada una vez por cada nivel. */
const MAX_LEVELS = 3;

function decoded(text: string): string {
  let result = text;
  for (let level = 0; level < MAX_LEVELS; level += 1) {
    try {
      const next = decodeURIComponent(result.replace(/\+/g, ' '));
      if (next === result) break;
      result = next;
    } catch {
      break;
    }
  }
  return result;
}

/** Lo que sigue a `/reset-password/` o `/token/` es la credencial, salvo que sea una palabra. */
const isPathSecret = (previous: string | undefined, text: string): boolean =>
  previous !== undefined && isSecretName(previous) && (/\d/.test(text) || text.length >= 16);

/** Una parte de la ruta que es un correo, un teléfono, un documento o una credencial. */
function cleanPath(path: string): string {
  return path
    .split('/')
    .map((part, index, parts) => {
      const text = decoded(part);
      const isNumber = !/\p{L}/u.test(text) && text.replace(/\D/g, '').length >= 7;
      return isNumber || hasEmail(text) || isPathSecret(parts[index - 1], text) ? '[oculto]' : part;
    })
    .join('/');
}

/** La dirección de una página del sitio, completa o solo la ruta: además se limpia lo que va en la ruta. */
function cleanPage(address: string): string {
  const [, origin = '', path = '', query, hash] =
    /^(https?:\/\/[^/?#]*)?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is.exec(address) ?? [];
  const host = origin.replace(/^(https?:\/\/).*@/i, '$1');
  const route = path.includes(';') ? cleanPairs(path, ';') : cleanPath(path);
  return `${host}${route}${query === undefined ? '' : `?${cleanPairs(query)}`}${hash === undefined ? '' : `#${/^!?\//.test(hash) ? cleanPage(hash) : cleanPairs(hash)}`}`;
}

/** `a=1&b=2` con cada valor limpio. Lo que no cambia queda como viajó. */
export function cleanPairs(text: string, separator = '&'): string {
  return text
    .split(separator)
    .map((pair) => {
      const at = pair.indexOf('=');
      if (at < 0) return cleanText(pair);
      const value = decoded(pair.slice(at + 1));
      const whole = String(cleanValue(decoded(pair.slice(0, at)), value));
      // Un objeto entero en un parámetro: cada dato se juzga además por su propio nombre.
      const clean = whole === value && /^\s*[[{]/.test(value) ? cleanBody(value) : whole;
      return clean === value ? cleanText(pair) : `${pair.slice(0, at)}=${clean}`;
    })
    .join(separator);
}

/** La dirección de un envío: sin usuario ni ancla, con los parámetros limpios, también los que van en la ruta con `;`. */
export function cleanAddress(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return cleanText(url);
  const path = parsed.pathname.includes(';') ? cleanPairs(parsed.pathname, ';') : cleanText(parsed.pathname);
  return `${parsed.origin}${path}${parsed.search ? `?${cleanPairs(parsed.search.slice(1))}` : ''}`;
}

/** Todo un objeto que salió del sitio, con cada dato limpio según su campo. */
export function cleanTree(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => cleanTree(item, key));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [cleanText(name), cleanTree(item, name)]));
  if (typeof value === 'string' && /^\s*[[{]/.test(value)) return cleanBody(value);
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? cleanValue(key, value)
    : value;
}

/** El cuerpo de un envío: JSON, multipart o pares `a=1&b=2` por línea, como los lotes de GA4. */
export function cleanBody(body: string): string {
  if (/^\s*[[{]/.test(body)) {
    try {
      return JSON.stringify(cleanTree(redactDeep(JSON.parse(body))));
    } catch {
      // No era JSON: se trata como texto.
    }
  }
  if (/Content-Disposition:\s*form-data/i.test(body)) {
    return cleanText(
      body.replace(
        /(; name="([^"]*)"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n)([\s\S]*?)(?=\r?\n--)/g,
        (_all, head: string, name: string, value: string) => `${head}${cleanValue(name, value)}`
      )
    );
  }
  return body
    .split('\n')
    .map((line) => (/^[^\s=&]+=/.test(line) ? cleanPairs(line.replace(/\r$/, '')) : cleanText(line)))
    .join('\n');
}

/** El resultado de una prueba, para guardarlo o mostrarlo. La cuenta que va en la ruta de un envío se conserva. */
export function cleanResult<T extends QASuiteResult>(result: T): T {
  const { itemId, sessionId, tracking, liveTraffic, ...rest } = result;
  return {
    ...(cleanTree(rest) as T),
    itemId,
    sessionId,
    ...(tracking && {
      tracking: {
        ...tracking,
        hits: tracking.hits.map((hit) => ({
          ...(cleanTree(hit) as typeof hit),
          request: {
            ...hit.request,
            url: cleanAddress(hit.request.url),
          },
        })),
      },
    }),
    ...(liveTraffic && {
      liveTraffic: {
        ...(cleanTree(liveTraffic) as typeof liveTraffic),
        blockedPlatformHits: liveTraffic.blockedPlatformHits.map(({ url, ...hit }) => ({
          ...hit,
          url: cleanAddress(url),
        })),
      },
    }),
  };
}
