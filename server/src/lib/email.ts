/**
 * Encuentra y oculta correos, también escritos con `%40`, entidades, caracteres invisibles o base64.
 * El costo crece con el largo del texto: puede venir de un sitio o de un contenedor ajeno.
 */
export interface TextSpan {
  start: number;
  end: number;
}

/** El texto ya decodificado, y de qué parte del original sale cada carácter. */
interface Normalized {
  text: string;
  starts: number[];
  ends: number[];
}

const PIECE =
  /(?:%(?:25)*[0-9a-f]{2})+|&(?:#\d{1,7}|#x[0-9a-f]{1,6}|commat|period);|\\(?:u00[0-9a-f]{2}|x[0-9a-f]{2})|[^]/giu;
const ENCODED_BYTE = /%(?:25)*([0-9a-f]{2})/gi;
const INVISIBLE = /^\p{Default_Ignorable_Code_Point}$/u;
const AT = /[@＠﹫]|%(?:25)*40|&#0*64;|&#x0*40;|&commat;|\\u0040|\\x40/iu;

const LOCAL = /[\p{L}\p{M}\p{N}._+-]/u;
const DOMAIN = /[\p{L}\p{M}\p{N}._-]*/uy;
/** Por dónde puede terminar un dominio; lo que siga en esa parte no es del correo. */
const TOP_LEVEL = /^(?:xn--[a-z0-9-]+|\p{L}[\p{L}\p{M}]+)/iu;
/** `logo@2x.png` es un archivo. */
const FILE = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|m?js|css|json|map)$/i;

const BASE64 = /[a-z0-9+/_-]{12,}={0,2}/gi;
const CONTROL = /(?![\t\n\r])\p{Cc}/u;

/** Cuántos bytes ocupa un carácter UTF-8, según el primero. */
const byteLength = (first: number) =>
  first < 0x80 ? 1 : first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;

function decodePiece(piece: string): string {
  const code = /^&#x([0-9a-f]+);$/i.exec(piece)?.[1] ?? /^\\[ux]([0-9a-f]+)$/i.exec(piece)?.[1];
  const point = code ? parseInt(code, 16) : Number(/^&#(\d+);$/.exec(piece)?.[1] ?? NaN);
  if (point <= 0x10ffff) return String.fromCodePoint(point);
  if (/^&commat;$/i.test(piece)) return '@';
  if (/^&period;$/i.test(piece)) return '.';
  return piece;
}

function normalize(source: string): Normalized {
  const text: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const push = (raw: string, start: number, end: number) => {
    if (INVISIBLE.test(raw)) return;
    const value = raw < '\u0080' ? raw : raw.normalize('NFKC');
    for (let index = 0; index < value.length; index += 1) {
      text.push(value[index]!);
      starts.push(start);
      ends.push(end);
    }
  };
  for (const match of source.matchAll(PIECE)) {
    const piece = match[0];
    const start = match.index;
    if (piece[0] !== '%' || piece.length === 1) {
      push(decodePiece(piece), start, start + piece.length);
      continue;
    }
    const bytes = [...piece.matchAll(ENCODED_BYTE)];
    for (let index = 0; index < bytes.length;) {
      const group = bytes.slice(index, index + byteLength(parseInt(bytes[index]![1]!, 16)));
      const last = group.at(-1)!;
      const char = Buffer.from(group.map((byte) => parseInt(byte[1]!, 16))).toString('utf8');
      push(char, start + group[0]!.index, start + last.index + last[0].length);
      index += group.length;
    }
  }
  return { text: text.join(''), starts, ends };
}

/** Dónde termina el dominio que empieza en `from`, o -1 si no lo es. */
function domainEnd(text: string, from: number): number {
  DOMAIN.lastIndex = from;
  const labels = (DOMAIN.exec(text)?.[0] ?? '').split('.');
  const empty = labels.indexOf('');
  if (empty !== -1) labels.length = empty;
  while (labels.length > 1) {
    const top = TOP_LEVEL.exec(labels.pop()!)?.[0];
    if (top) return from + labels.join('.').length + 1 + top.length;
  }
  return -1;
}

const isSpace = (char: string | undefined) => char === ' ' || char === '\t' || char === '\u00a0';

/** Correos en un texto ya normalizado. Se busca desde cada `@` hacia los lados: ningún tramo se recorre más de una vez por lado. */
function plainEmails(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    // `ana @ example.com`: solo si hay un espacio a cada lado, para no tomar «a @marca.com».
    const gap = isSpace(text[at - 1]) && isSpace(text[at + 1]) ? 1 : 0;
    let start = at - gap;
    while (start > 0 && LOCAL.test(text[start - 1]!)) start -= 1;
    if (!/[\p{L}\p{N}]/u.test(text.slice(start, at))) continue;
    const end = domainEnd(text, at + 1 + gap);
    if (end !== -1 && !FILE.test(text.slice(at, end))) spans.push({ start, end });
  }
  return spans;
}

function decodesToEmail(token: string): boolean {
  const decoded = Buffer.from(token, 'base64').toString('utf8');
  // Un binario no es texto: de una imagen saldrían correos por azar.
  return (
    decoded.includes('@') && !decoded.includes('\ufffd') && !CONTROL.test(decoded) && plainEmails(decoded).length > 0
  );
}

function encodedEmails(text: string): TextSpan[] {
  return [...text.matchAll(BASE64)].flatMap((match) => {
    const [token] = match;
    if (decodesToEmail(token)) return [{ start: match.index, end: match.index + token.length }];
    // En una ruta, `/` separa partes.
    let start = match.index;
    return token.split('/').flatMap((part) => {
      const span = { start, end: start + part.length };
      start = span.end + 1;
      return part.length >= 12 && part.length < token.length && decodesToEmail(part) ? [span] : [];
    });
  });
}

/** Dónde están los correos en el texto original, en orden y sin superponerse. */
export function findEmails(source: string): TextSpan[] {
  if (!AT.test(source) && source.search(BASE64) === -1) return [];
  const { text, starts, ends } = normalize(source);
  const spans = [...plainEmails(text), ...encodedEmails(text)]
    .map(({ start, end }) => ({ start: starts[start]!, end: ends[end - 1]! }))
    .sort((a, b) => a.start - b.start);
  const merged: TextSpan[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  return merged;
}

export const hasEmail = (text: string): boolean => findEmails(text).length > 0;

/** El mismo texto, con cada correo reemplazado. */
export function hideEmails(text: string, replacement = '[correo]'): string {
  let result = '';
  let from = 0;
  for (const { start, end } of findEmails(text)) {
    result += text.slice(from, start) + replacement;
    from = end;
  }
  return result + text.slice(from);
}
