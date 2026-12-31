/**
 * Lo que el sitio envía a su servidor y recibe de él, sin sus datos: ruta, método, estado y la
 * forma (clave y tipo). El valor se entrega solo de los campos que dicen cómo terminó el pedido
 * (éxito, estado, código y mensaje de error) y solo de lo recibido. Cabeceras, cookies y
 * parámetros de la dirección no se leen para el resultado.
 */
import type { Page, Request } from 'playwright';
import { hasEmail, hideEmails } from '../lib/email.js';
import { redactSecrets } from '../lib/redact.js';
import { isPlatformHitRequest } from './live-traffic-guard.js';

export type ValueType = 'número' | 'texto' | 'sí o no' | 'vacío' | 'lista' | 'objeto';

export interface ShapeField {
  key: string;
  type: ValueType;
  /** Solo en lo recibido y solo si el campo dice el resultado. */
  value?: string | number | boolean;
}

const MAX_FIELDS = 60;
const MAX_DEPTH = 4;
const MAX_BODY = 200_000;
const MAX_MESSAGE = 160;

const FILE = /\.(html?|xhtml|php|aspx?|jsp|jsf|do|action|cgi|cfm|json|xml|txt|pdf|m?js|css|svc|asmx|graphql)$/i;

/** Un correo, un número largo o un código: identifican a alguien o algo, no describen la estructura. */
function isIdentifier(raw: string): boolean {
  let part = raw;
  try {
    part = decodeURIComponent(raw);
  } catch {
    // Se juzga como llegó.
  }
  const digits = part.replace(/\D/g, '').length;
  return (
    /@|%(25)*40/.test(part) ||
    hasEmail(part) ||
    /^\d+$/.test(part) ||
    /\d{5,}/.test(part) ||
    // `999-888-777`: un teléfono o un documento con separadores.
    (digits >= 5 && !/\p{L}/u.test(part)) ||
    /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) ||
    (part.length >= 12 && digits > 0 && /[a-z]/i.test(part) && !/^[a-z]+(-[a-z]+)*-?v?\d{1,2}$/i.test(part))
  );
}

/** `juan.perez` es una persona; `contacto.html`, un archivo. */
const isPersonName = (part: string) => /^\p{L}{2,}(\.\p{L}{2,})+\d*$/u.test(part) && !FILE.test(part);

/** `/pedidos/12345` → `/pedidos/:id`. */
export const templatePath = (path: string): string =>
  path
    .split('/')
    .map((part) => (part && (isIdentifier(part) || (path.includes('/') && isPersonName(part))) ? ':id' : part))
    .join('/')
    .slice(0, 200);

const typeOf = (value: unknown): ValueType =>
  value === null || value === undefined
    ? 'vacío'
    : Array.isArray(value)
      ? 'lista'
      : typeof value === 'number'
        ? 'número'
        : typeof value === 'boolean'
          ? 'sí o no'
          : typeof value === 'object'
            ? 'objeto'
            : 'texto';

const safeKey = (key: string) => (isIdentifier(key) ? '{id}' : key.slice(0, 40));
/** Un nombre que puso el sitio: queda, sin el identificador que lleve dentro (`carrito_45879632` → `carrito_{id}`). */
export const cleanName = (name: string, max = 80): string =>
  hideEmails(redactSecrets(name))
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '{id}')
    .replace(/\d[\d-]{3,}\d/g, '{id}')
    .slice(0, max);

/** La dirección de una página sin parámetros ni identificadores. */
export function templateUrl(url: string): string {
  const parsed = URL.parse(url);
  return parsed ? `${parsed.origin}${templatePath(parsed.pathname)}` : '';
}

const flatKey = (key: string) => key.toLowerCase().replace(/[^a-z]/g, '');

const WRAPPERS = new Set(['data', 'result', 'response', 'payload', 'body']);
const ERROR_BOXES = new Set(['error', 'errors']);
const BOOLEAN_KEYS = new Set(['success', 'successful', 'ok', 'exito', 'exitoso', 'error', 'haserror', 'iserror']);
const STATUS_KEYS = new Set(['status', 'statuscode', 'estado', 'resultcode', 'responsecode']);
const CODE_KEYS = new Set(['code', 'codigo']);
const ERROR_CODE_KEYS = new Set(['errorcode', 'codigoerror']);
const ERROR_TEXT_KEYS = new Set(['errormessage', 'errordescription', 'mensajeerror', 'errormsg']);
const TEXT_KEYS = new Set(['message', 'msg', 'mensaje', 'detail', 'description', 'error', 'errors']);
const FAILED_STATUS = /error|fail|reject|denied|declin|invalid|rechaz|deneg|fallid/i;

/** El resultado está en la raíz, en una envoltura común o dentro de un objeto de error. */
const placeOf = (parents: readonly string[]) => {
  const inError = parents.some((part) => ERROR_BOXES.has(flatKey(part)));
  const clean = parents.filter((part) => part !== '[0]');
  const atTop = clean.length === 0 || (clean.length === 1 && WRAPPERS.has(flatKey(clean[0]!)));
  return { inError, isResultPlace: inError || (atTop && parents.length === clean.length) };
};

function looksFailed(status: number, body: unknown): boolean {
  if (status >= 400) return true;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  return Object.entries(body).some(([key, value]) => {
    const name = flatKey(key);
    if ((name === 'success' || name === 'ok' || name === 'successful' || name === 'exito') && value === false)
      return true;
    if (
      ERROR_BOXES.has(name) ||
      ERROR_CODE_KEYS.has(name) ||
      ERROR_TEXT_KEYS.has(name) ||
      name === 'haserror' ||
      name === 'iserror'
    )
      return Boolean(value) && !(Array.isArray(value) && value.length === 0) && value !== '0';
    return STATUS_KEYS.has(name) && typeof value === 'string' && FAILED_STATUS.test(value);
  });
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Un mensaje de error puede repetir datos de la persona: se quitan antes de devolverlo. */
export function cleanResultText(text: string, known: readonly string[] = []): string {
  let clean = redactSecrets(text.replace(/\s+/g, ' ').trim().slice(0, 500));
  const words = known.flatMap((value) => [value, ...value.split(/\s+/)]).filter((value) => value.trim().length >= 3);
  for (const value of [...new Set(words)].sort((a, b) => b.length - a.length)) {
    clean = clean.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(value)}(?![\\p{L}\\p{N}])`, 'giu'), '[dato]');
  }
  clean = hideEmails(clean)
    .replace(/\bhttps?:\/\/\S+/gi, '[dirección]')
    // `palabra.palabra` suele ser un usuario o un dominio.
    .replace(/(?<![\p{L}\p{N}_-])\p{L}[\p{L}\p{N}_-]*(\.\p{L}[\p{L}\p{N}_-]*)+/gu, '[dato]')
    .replace(/(?<![\p{L}])(["'«“‘])(?!\s)[^"'»”’]{1,120}(["'»”’])(?![\p{L}])/gu, '[dato]')
    .replace(/\+?\d[\d\s().-]{4,}\d/g, '[número]')
    .replace(/(?<![\p{L}\p{N}])(?=[\p{L}_-]*\d)(?=[\d_-]*\p{L})[\p{L}\p{N}_-]{5,}(?![\p{L}\p{N}])/gu, '[dato]')
    .replace(/\d{4,}/g, '[número]')
    .replace(/[\p{L}\p{N}_.=+/-]{24,}/gu, '[dato]');
  // Fuera del inicio de una frase, una palabra con mayúscula suele ser un nombre. Al inicio, lo es
  // si va seguida de una coma o de otra palabra con mayúscula.
  clean = clean.replace(/\p{Lu}[\p{L}'’-]*/gu, (word, at: number, all: string) => {
    const starts = /(^|[.!?¡¿:]\s*)$/.test(all.slice(0, at));
    const named = /^(,|\s+\p{Lu})/u.test(all.slice(at + word.length));
    return starts && !named ? word : '[nombre]';
  });
  return clean
    .replace(/(\[nombre\]\s*){2,}/g, '[nombre] ')
    .slice(0, MAX_MESSAGE)
    .trim();
}

function resultValue(
  key: string,
  value: unknown,
  parents: readonly string[],
  failed: boolean,
  known: readonly string[]
): ShapeField['value'] {
  const { inError, isResultPlace } = placeOf(parents);
  if (!isResultPlace) return undefined;
  const name = flatKey(key);
  if (typeof value === 'boolean') return BOOLEAN_KEYS.has(name) ? value : undefined;
  const isErrorCode = ERROR_CODE_KEYS.has(name) || (CODE_KEYS.has(name) && (inError || failed));
  if (STATUS_KEYS.has(name) || isErrorCode) {
    if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) < 100_000 ? value : undefined;
    if (typeof value !== 'string') return undefined;
    if (redactSecrets(value) !== value) return '[oculto]';
    // Un código es una palabra de sistema (`ok`, `OUT_OF_STOCK`, `E42`). «Jalisco», que también es un estado, no.
    if (
      /^(\d{1,5}|[a-z]+([_-][a-z0-9]+)*\d{0,3}|[A-Z]+([_-][A-Z0-9]+)*\d{0,3}|[a-z]+([A-Z][a-z]+)+)$/.test(value) &&
      value.length <= 40
    )
      return value;
    return failed || inError ? cleanResultText(value, known) : undefined;
  }
  const isText = ERROR_TEXT_KEYS.has(name) || (TEXT_KEYS.has(name) && (failed || inError));
  return isText && typeof value === 'string' ? cleanResultText(value, known) : undefined;
}

function shape(body: unknown, result?: { failed: boolean; known: readonly string[] }): ShapeField[] {
  const out: ShapeField[] = [];
  const visit = (value: unknown, key: string, parents: string[], path: string): void => {
    if (out.length >= MAX_FIELDS) return;
    const type = typeOf(value);
    const isBranch =
      (type === 'objeto' && parents.length < MAX_DEPTH) ||
      (type === 'lista' && parents.length < MAX_DEPTH && typeof (value as unknown[])[0] === 'object');
    if (path && !isBranch) {
      const found = result && resultValue(key, value, parents, result.failed, result.known);
      out.push({ key: path, type, ...(found === undefined || found === '' ? {} : { value: found }) });
    }
    if (!isBranch) return;
    const nextParents = path ? [...parents, key] : parents;
    if (Array.isArray(value)) return visit(value[0], '[0]', nextParents, `${path}[0]`);
    for (const [name, item] of Object.entries(value as object))
      visit(item, name, nextParents, path ? `${path}.${safeKey(name)}` : safeKey(name));
  };
  visit(body, '', [], '');
  return out;
}

/** Los textos que viajaron, para no repetirlos dentro de un mensaje. */
function textsOf(value: unknown, out: string[] = [], depth = 0, key = ''): string[] {
  if (out.length >= 200 || depth > MAX_DEPTH) return out;
  const name = flatKey(key);
  if (typeof value === 'string') {
    if (!STATUS_KEYS.has(name) && !TEXT_KEYS.has(name) && !ERROR_TEXT_KEYS.has(name)) out.push(value.slice(0, 200));
  } else if (value && typeof value === 'object') {
    for (const [child, item] of Object.entries(value))
      textsOf(item, out, depth + 1, Array.isArray(value) ? key : child);
  }
  return out;
}

export interface Exchange {
  status: number | null;
  /** Lo enviado y lo recibido ya leídos: un objeto, o `undefined` si no tiene estructura. */
  sent: unknown;
  received: unknown;
  /** Textos de la dirección, que tampoco se repiten. */
  query?: readonly string[];
}

export function shapeOfExchange({ status, sent, received, query = [] }: Exchange): {
  sent?: ShapeField[];
  received?: ShapeField[];
} {
  const known = [...query, ...textsOf(sent), ...textsOf(received)];
  const sentShape = shape(sent);
  const receivedShape = shape(received, { failed: looksFailed(status ?? 0, received), known });
  return {
    ...(sentShape.length ? { sent: sentShape } : {}),
    ...(receivedShape.length ? { received: receivedShape } : {}),
  };
}

/** JSON, formulario o multipart. De otro texto no sale nada: podría ser el dato mismo. */
export function parseBody(text: string | null | undefined, contentType: string): unknown {
  if (!text || text.length > MAX_BODY) return undefined;
  const trimmed = text.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  if (/multipart\/form-data/i.test(contentType))
    return Object.fromEntries([...text.matchAll(/; name="([^"]{1,60})"/g)].map((match) => [match[1]!, '']));
  if (/x-www-form-urlencoded/i.test(contentType)) return Object.fromEntries(new URLSearchParams(text));
  return undefined;
}

export interface ObservedEndpoint {
  method: string;
  /** Sin parámetros y con los identificadores reemplazados por `:id`. */
  url: string;
  path: string;
  /** null: no hubo respuesta. */
  status: number | null;
  sent?: ShapeField[];
  received?: ShapeField[];
  /** La exploración lo detuvo: no llegó al servidor. */
  blocked?: boolean;
  count: number;
}

export async function describeRequest(
  request: Request,
  status: number | null,
  responseBody?: unknown
): Promise<Omit<ObservedEndpoint, 'count'> | null> {
  let parsed: URL;
  try {
    parsed = new URL(request.url());
  } catch {
    return null;
  }
  const headers = request.headers();
  const sent = parseBody(request.postData(), headers['content-type'] ?? '');
  const path = templatePath(parsed.pathname);
  return {
    method: request.method(),
    url: `${parsed.origin}${path}`,
    path,
    status,
    ...shapeOfExchange({ status, sent, received: responseBody, query: [...parsed.searchParams.values()] }),
  };
}

/** Un pedido del sitio a su servidor: `fetch`, `XMLHttpRequest` o un formulario enviado. */
export const isSiteCall = (request: Request): boolean =>
  (['fetch', 'xhr'].includes(request.resourceType()) ||
    (request.resourceType() === 'document' && request.method() !== 'GET')) &&
  !isPlatformHitRequest(request.url(), request.resourceType());

/**
 * Anota los pedidos que la página hace y sus respuestas. Los repetidos, incluidos los reintentos
 * y las consultas periódicas, son una sola fila con su cuenta.
 */
export function recordEndpoints<Extra extends object>(page: Page, extra: (request: Request) => Extra, limit = 200) {
  const rows = new Map<string, ObservedEndpoint & Extra>();
  const pending: Array<Promise<void>> = [];
  const add = (
    request: Request,
    status: number | null,
    body: unknown,
    tags: Extra,
    more: Partial<ObservedEndpoint> = {}
  ) =>
    describeRequest(request, status, body).then((found) => {
      if (!found) return;
      const row = { ...found, ...more, ...tags };
      const key = JSON.stringify(row);
      const known = rows.get(key);
      if (known) known.count += 1;
      else if (rows.size < limit) rows.set(key, { ...row, count: 1 });
    });
  page.on('response', (response) => {
    const request = response.request();
    if (!isSiteCall(request)) return;
    const tags = extra(request);
    pending.push(
      (async () => {
        const isJson = /json/i.test(response.headers()['content-type'] ?? '');
        const body = isJson ? parseBody(await response.text().catch(() => ''), 'application/json') : undefined;
        await add(request, response.status(), body, tags);
      })().catch(() => {})
    );
  });
  page.on('requestfailed', (request) => {
    if (!isSiteCall(request)) return;
    pending.push(
      add(request, null, undefined, extra(request), {
        blocked: /blocked_?by_?client/i.test(request.failure()?.errorText ?? '') || undefined,
      }).catch(() => {})
    );
  });
  return {
    async read(): Promise<Array<ObservedEndpoint & Extra>> {
      // Una respuesta que no termina de llegar no detiene la observación.
      let timer: NodeJS.Timeout | undefined;
      const limitTime = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3_000);
      });
      await Promise.race([Promise.allSettled(pending), limitTime]);
      clearTimeout(timer);
      return [...rows.values()];
    },
  };
}
