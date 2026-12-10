/**
 * Normalización del payload de un request (ver tracking/types.ts).
 *
 * Es el ÚNICO lugar que sabe leer cuerpos, para que ningún provider
 * reimplemente parseo. Tres formatos reales:
 *
 * 1. **Query string** (`?en=page_view&ep.section=home`): el caso de los hits
 *    GET de GA4, Meta (`/tr`), LinkedIn (`/collect`), Bing (`/action`), X Ads.
 * 2. **Cuerpo URL-encoded** (`en=...&ep.section=...`), con una variante que
 *    importa: GA4 **agrupa varios hits en un mismo POST separados por `\r\n`**,
 *    así que el cuerpo se parte en segmentos y cada segmento es un hit con sus
 *    propios parámetros. Contar y leer los hits por segmento es lo que evita
 *    confundir "un request" con "un evento".
 * 3. **Cuerpo JSON** (TikTok `/api/vN/track`): se aplana con paths (`context.pixel.code`),
 *    que es lo que permite que un diccionario de parámetros anidados funcione igual
 *    que uno plano (idea tomada de `parsePostData` de Omnibug).
 *
 * Si el request quedó **abortado** (el click navegó y Chromium cortó el POST),
 * `bodyReadable` queda en `false`: el hit puede seguir identificándose por su
 * URL, pero sus parámetros NO son verificables. El veredicto tiene que decir
 * eso, no "no disparó".
 */
import type { HitMechanism, ParsedPayload, TrackingRequest } from './types.js';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

export function inferMechanism(request: TrackingRequest): HitMechanism {
  const resourceType = (request.resourceType ?? '').toLowerCase();
  if (resourceType === 'ping') return 'beacon';
  if (resourceType === 'image' || resourceType === 'img') return 'img';
  if (resourceType === 'fetch') return 'fetch';
  if (resourceType === 'xhr') return 'xhr';
  return 'unknown';
}

/** Decodifica tolerante: un `%` mal formado no debe tirar el parseo. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, '%20'));
  } catch {
    return value.replace(/\+/g, ' ');
  }
}

/** `a=b&c=d` → `{a, c}`. Ignora pares sin `=`, no inventa claves. */
export function parseUrlEncoded(input: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const pair of input.split('&')) {
    if (!pair.trim()) continue;
    const index = pair.indexOf('=');
    const key = index === -1 ? pair : pair.slice(0, index);
    const value = index === -1 ? '' : pair.slice(index + 1);
    if (!key.trim()) continue;
    params[safeDecode(key.trim())] = safeDecode(value);
  }
  return params;
}

/**
 * Aplana un JSON a `clave.subclave` / `clave[0].subclave`. Los objetos vacíos y
 * los `null` se ignoran (no aportan información y ensucian el matching).
 */
export function flattenJson(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (value === null || value === undefined) return out;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (prefix) out[prefix] = String(value);
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenJson(item, `${prefix}[${index}]`, out));
    return out;
  }
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenJson(item, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

/**
 * Segmenta el cuerpo en hits. GA4 manda varios hits en un POST separados por
 * `\r\n`; si no hay separadores, el cuerpo entero es un solo hit.
 */
export function splitBodyIntoHits(body: string): string[] {
  return body
    .split(/\r\n|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Cuerpo `multipart/form-data` → `name` → valor. **Meta manda su hit `tr` así**
 * (verificado contra el sitio real el 2026-09-19: `POST https://www.facebook.com/tr/`
 * con `Content-Disposition: form-data; name="id"` / `name="ev"` / `dl` / `ts`…),
 * no solo en la query del `GET ?id=…&ev=…` clásico.
 */
export function parseMultipart(body: string): Record<string, string> {
  const params: Record<string, string> = {};
  for (const parte of body.split(/^--/m)) {
    const match = parte.match(/Content-Disposition:[^\n]*name="([^"]+)"[\s\S]*?\r?\n\r?\n([\s\S]*)/i);
    if (!match) continue;
    const nombre = match[1];
    const valor = match[2].replace(/\r?\n$/, '').trim();
    if (nombre) params[nombre] = valor;
  }
  return params;
}

export function parsePayload(request: TrackingRequest): ParsedPayload {
  const mechanism = inferMechanism(request);
  const isBodyMethod = BODY_METHODS.has(request.method.toUpperCase());
  const rawBody = request.body ?? '';
  const bodyReadable = !(isBodyMethod && request.aborted === true && rawBody.length === 0);

  // Query: siempre está, incluso en un POST (varios vendors reparten params
  // entre query y cuerpo).
  const query: Record<string, string> = {};
  try {
    const url = new URL(request.url);
    for (const [key, value] of url.searchParams.entries()) query[key] = value;
  } catch {
    // URL no parseable (raro): se sigue solo con el cuerpo.
  }

  const batches: Array<Record<string, string>> = [];
  if (rawBody.length > 0) {
    const looksJson = rawBody.trimStart().startsWith('{') || rawBody.trimStart().startsWith('[');
    if (rawBody.trimStart().startsWith('--')) {
      batches.push({ ...query, ...parseMultipart(rawBody) });
    } else if (looksJson) {
      try {
        batches.push({ ...query, ...flattenJson(JSON.parse(rawBody)) });
      } catch {
        batches.push({ ...query, ...parseUrlEncoded(rawBody) });
      }
    } else {
      const segments = splitBodyIntoHits(rawBody);
      for (const segment of segments) {
        const looksJsonSegment = segment.startsWith('{') || segment.startsWith('[');
        if (looksJsonSegment) {
          try {
            batches.push({ ...query, ...flattenJson(JSON.parse(segment)) });
            continue;
          } catch {
            // cae al parseo url-encoded
          }
        }
        batches.push({ ...query, ...parseUrlEncoded(segment) });
      }
    }
  }
  if (batches.length === 0) batches.push({ ...query });

  // `params` es la vista cómoda (último hit gana). Los providers que necesitan
  // distinguir hits usan `batches`.
  const params = batches.reduce<Record<string, string>>((acc, batch) => ({ ...acc, ...batch }), {});

  return { params, batches, bodyReadable, mechanism };
}
