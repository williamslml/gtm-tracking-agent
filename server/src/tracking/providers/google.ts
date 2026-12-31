/**
 * Providers de Google: GA4, Google Ads y Floodlight (ver tracking/types.ts).
 *
 * Patrones y diccionarios tomados de Omnibug (MIT) y **verificados contra hits
 * reales nuestros** (GA4: contenedor `100000001`, `tid=G-PRUEBA0001`).
 *
 * **Colisión resuelta acá**: Clarity y Ads usan endpoints con pinta de
 * `/g/collect`, y el `.doubleclick.net` de Floodlight se parece al de Ads. Cada
 * provider declara sus hosts y el registry resuelve por especificidad, así que
 * un hit de `clarity.ms/collect` nunca se reporta como GA4 (el bug que Omnibug
 * evita con un lookbehind en su patrón de GA4).
 *
 * Todos los providers consumen el payload YA parseado (`tracking/payload.ts`):
 * acá no se vuelve a leer la URL ni el cuerpo, salvo el caso especial de
 * Floodlight, que codifica sus parámetros en el PATH con `;` y por eso no los ve
 * `URLSearchParams`.
 */
import type { TrackingProvider } from '../types.js';
import { firstParam, matchHost, matchParams, matchPath, pathnameOf, scoreMatch, hostnameOf, pick } from './shared.js';

const GA4_HOSTS = ['google-analytics.com', 'analytics.google.com'];

export const ga4Provider: TrackingProvider = {
  platform: 'ga4',
  label: 'GA4',
  category: 'analytics',
  hosts: GA4_HOSTS,
  match(request, payload) {
    const host = matchHost(GA4_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/g/collect'], pathnameOf(request.url));
    if (!path) return null;
    // Señales: `tid` con forma de Measurement ID y `en` (nombre del evento). No
    // se exigen como condición (un hit de GA4 sin `en` existe y hay que
    // reportarlo), pero suben la confianza y quedan como evidencia.
    const params = matchParams(payload.params, { tid: /^G-[A-Z0-9]{6,}$/i });
    const extras = payload.params.en ? ['event:' + payload.params.en.slice(0, 40)] : [];
    return scoreMatch({ host, path, params, extras });
  },
  parse(_request, payload) {
    return {
      accountId: firstParam(payload.params, ['tid']),
      event: firstParam(payload.params, ['en']),
      params: {
        ...renamed(payload.params),
        ...withoutPrefix(payload.params, ['ep.', 'epn.']),
        ...(payload.params.cu ? { currency: payload.params.cu } : {}),
      },
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de GA4 no trae `tid` (Measurement ID)');
    else if (!/^G-[A-Z0-9]{6,}$/i.test(hit.accountId)) problems.push(`\`tid\` con forma inesperada: ${hit.accountId}`);
    if (hit.bodyReadable && !hit.event) problems.push('El envío de GA4 no trae `en` (nombre del evento)');
    return problems;
  },
};

/** Lo que GA4 manda con nombre corto y sin prefijo. */
const SHORT_NAMES: Record<string, string> = {
  dl: 'page_location',
  dt: 'page_title',
  dr: 'page_referrer',
  ul: 'language',
  uid: 'user_id',
};

const renamed = (params: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(SHORT_NAMES).flatMap(([short, name]) => (params[short] ? [[name, params[short]]] : []))
  );

const ADS_HOSTS = ['googleadservices.com', 'googleads.g.doubleclick.net'];

export const googleAdsProvider: TrackingProvider = {
  platform: 'google_ads',
  label: 'Google Ads',
  category: 'advertising',
  hosts: ADS_HOSTS,
  match(request, payload) {
    const host = matchHost(ADS_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(
      ['/pagead/conversion', '/pagead/viewthroughconversion', '/pagead/1p-conversion'],
      pathnameOf(request.url)
    );
    if (!path) return null;
    const params = matchParams(payload.params, { label: /^[\w-]{6,}$/, tid: /^(G|AW|DC|GTM)-[A-Z0-9]+$/i });
    return scoreMatch({ host, path, params });
  },
  parse(request, payload) {
    return {
      // En el hit del tag `awct`, el ID de la cuenta va en el PATH (`/pagead/conversion/<id>/`), no en un
      // parámetro.
      accountId: adsAccountFromPath(request.url) ?? firstParam(payload.params, ['tid', 'conversion_id', 'id']),
      // Ads no manda nombre de evento: la conversión se identifica por su label.
      // El hit real sí trae `en=conversion` (marca de que es una conversión).
      event: firstParam(payload.params, ['label']),
      params: pick(payload.params, ['value', 'currency_code', 'transaction_id', 'em', 'gtm', 'cid', 'en']),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de Ads no trae identificador (`tid`/`conversion_id`)');
    else if (!/^(G|AW|DC|GTM)-[A-Z0-9]+$/i.test(hit.accountId) && !/^\d+$/.test(hit.accountId)) {
      problems.push(`Identificador de Ads con forma inesperada: ${hit.accountId}`);
    }
    return problems;
  },
};

const FLOODLIGHT_HOSTS = ['fls.doubleclick.net', 'ad.doubleclick.net'];

export const floodlightProvider: TrackingProvider = {
  platform: 'floodlight',
  label: 'Floodlight',
  category: 'advertising',
  hosts: FLOODLIGHT_HOSTS,
  match(request, payload) {
    const host = matchHost(FLOODLIGHT_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/activityi', '/activity'], pathnameOf(request.url));
    if (!path) return null;
    // Los parámetros de Floodlight van en el PATH (`;src=..;type=..;cat=..`).
    const merged = { ...floodlightPathParams(request.url), ...payload.params };
    const params = matchParams(merged, { src: /^\d+$/, cat: /^[A-Za-z0-9]+$/, type: /^[A-Za-z0-9]+$/ });
    return scoreMatch({ host, path, params, extras: path.includes('/activityi') ? ['formato:activityi'] : [] });
  },
  parse(request, payload) {
    const merged = { ...floodlightPathParams(request.url), ...payload.params };
    return {
      accountId: firstParam(merged, ['src', 'advertiser_id']),
      // La conversión es group tag + activity tag, no un nombre de evento.
      event: firstParam(merged, ['cat', 'type']),
      params: pick(merged, [
        ...['type', 'cat', 'ord', 'num', 'qty', 'cost'],
        ...Object.keys(merged).filter((key) => /^u\d+$/.test(key)),
      ]),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de Floodlight no trae `src` (advertiser ID)');
    if (!hit.event) problems.push('El envío de Floodlight no trae activity/group tag');
    return problems;
  },
};

/** `/activityi;src=123;type=a;cat=b;ord=9` → `{src, type, cat, ord}`. */
function floodlightPathParams(url: string): Record<string, string> {
  const path = pathnameOf(url);
  const index = path.indexOf(';');
  if (index === -1) return {};
  const params: Record<string, string> = {};
  for (const pair of path.slice(index + 1).split(';')) {
    const [key, ...value] = pair.split('=');
    if (key) params[key] = decoded(value.join('='));
  }
  return params;
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** `/pagead/conversion/123456789/` → `123456789` (el ID real va en el path). */
function adsAccountFromPath(url: string): string | null {
  const match = pathnameOf(url).match(/\/pagead\/(?:viewthrough)?conversion\/([^/]+)/);
  return match ? match[1] : null;
}

/** Saca el prefijo de los parámetros de evento de GA4 (`ep.section` → `section`). */
function withoutPrefix(params: Record<string, string>, prefixes: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    const prefix = prefixes.find((candidate) => key.startsWith(candidate));
    if (prefix) out[key.slice(prefix.length)] = value;
  }
  return out;
}
