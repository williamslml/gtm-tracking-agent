/** Un dato que salió del sitio, antes de guardarlo o mostrarlo: sin credenciales ni datos personales. */
import { fixedPersonalData } from '../gtm/personal-data.js';
import { cleanForReport, redactDeep } from '../lib/redact.js';

export type Value = string | number | boolean;

/** Cada dato se juzga por el nombre de su campo (`ep.email`, `ud[ph]`) y por la forma de su valor. */
export function cleanValue(key: string, value: Value): Value {
  // De una dirección se oculta lo que lleva, no la dirección entera.
  if (typeof value === 'string' && /^https?:\/\/[^\s?#]*\?/i.test(value)) return cleanForReport(cleanAddress(value));
  const field =
    key
      .split(/[.[\]]+/)
      .filter(Boolean)
      .at(-1) ?? '';
  if (fixedPersonalData({ parameter: [{ key: field, value: String(value) }] }).length > 0) return '[oculto]';
  const clean = redactDeep(value, field) as Value;
  return typeof clean === 'string' ? cleanForReport(clean) : clean;
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** `a=1&b=2` con cada valor limpio. Lo que no cambia queda como viajó. */
export function cleanPairs(text: string, separator = '&'): string {
  return text
    .split(separator)
    .map((pair) => {
      const at = pair.indexOf('=');
      if (at < 0) return cleanForReport(pair);
      const value = decoded(pair.slice(at + 1));
      const clean = String(cleanValue(decoded(pair.slice(0, at)), value));
      return clean === value ? pair : `${pair.slice(0, at)}=${clean}`;
    })
    .join(separator);
}

/** Una dirección sin usuario ni ancla, con los parámetros limpios, también los que van en la ruta con `;`. */
export function cleanAddress(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return cleanForReport(url);
  const path = parsed.pathname.includes(';') ? cleanPairs(parsed.pathname, ';') : cleanForReport(parsed.pathname);
  return `${parsed.origin}${path}${parsed.search ? `?${cleanPairs(parsed.search.slice(1))}` : ''}`;
}

function cleanTree(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => cleanTree(item, key));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, cleanTree(item, name)]));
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
    return cleanForReport(
      body.replace(
        /(; name="([^"]*)"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n)([\s\S]*?)(?=\r?\n--)/g,
        (_all, head: string, name: string, value: string) => `${head}${cleanValue(name, value)}`
      )
    );
  }
  return body
    .split('\n')
    .map((line) => (/^[^\s=&]+=/.test(line) ? cleanPairs(line.replace(/\r$/, '')) : cleanForReport(line)))
    .join('\n');
}
