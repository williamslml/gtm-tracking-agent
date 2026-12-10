/**
 * Provider de Meta Pixel (ver tracking/types.ts).
 *
 * Patrón y diccionario de Omnibug (MIT), con dos guardas anti-falso-positivo
 * tomadas textualmente de ahí:
 *
 * 1. El hit es `facebook.com/tr?...` **con query** (`?`), no cualquier URL de Facebook.
 * 2. Se descarta el beacon de microdata del navegador (`ev=microdata`), que no es
 *    un evento del tag.
 *
 * Además se exige `id` numérico (Pixel ID) con `queryPatterns`, que es el
 * mecanismo de precisión de PixelTracer (MIT).
 */
import { PLATFORM_NATIVE_EVENTS } from '../../gtm/platform-catalog.js';
import type { TrackingProvider } from '../types.js';
import { firstParam, matchHost, matchParams, matchPath, pathnameOf, scoreMatch, hostnameOf } from './shared.js';

const META_HOSTS = ['facebook.com', 'connect.facebook.net'];
const META_EVENTS = PLATFORM_NATIVE_EVENTS.meta;

/** Normaliza un nombre de evento para comparar (`PageView` ≡ `page_view` ≡ `pageview`). */
function normalizar(nombre: string): string {
  return nombre.toLowerCase().replace(/[^a-z0-9]/g, '');
}
const EVENTOS_NATIVOS = new Set(META_EVENTS.map(normalizar));

export const metaPixelProvider: TrackingProvider = {
  platform: 'meta',
  label: 'Meta',
  category: 'advertising',
  hosts: META_HOSTS,
  knownEvents: META_EVENTS,
  match(request, payload) {
    const host = matchHost(META_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/tr'], pathnameOf(request.url));
    if (!path) return null;
    // `ev=microdata` es un beacon del navegador, no del tag.
    if (payload.params.ev === 'microdata') return null;
    const params = matchParams(payload.params, { id: /^\d{6,}$/ });
    const extras = payload.params.ev ? ['event:' + payload.params.ev] : [];
    return scoreMatch({ host, path, params, extras });
  },
  parse(_request, payload) {
    return {
      accountId: firstParam(payload.params, ['id']),
      // Verificado con hits reales de producción (sitio-de-referencia.com, 2026-09-19):
      // `ev` lleva el nombre del evento y, si falta, el hit es el **PageView** de
      // la base — la base de Meta es obligatoria y es un PageView.
      event: firstParam(payload.params, ['ev']) ?? 'PageView',
      params: {
        ...pickPrefixed(payload.params, ['cd[', 'ud[']),
        ...elegir(payload.params, ['eid', 'fbp', 'fbc', 'dl', 'rl']),
      },
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El hit de Meta no trae `id` (Pixel ID)');
    else if (!/^\d{6,}$/.test(hit.accountId)) problems.push(`Pixel ID con forma inesperada: ${hit.accountId}`);
    // No es un error: los eventos custom existen y se mandan igual (Meta los
    // recibe con `trackSingleCustom`). Se compara normalizado porque la lista del
    // catálogo puede venir en snake_case (`page_view`) y el hit manda `PageView`
    // — sin normalizar, el PageView de la base se reportaba como "no nativo".
    if (hit.event && !EVENTOS_NATIVOS.has(normalizar(hit.event))) {
      problems.push(`evento no nativo de Meta (se envió como custom): ${hit.event}`);
    }
    return problems;
  },
};

/**
 * Parámetros de datos custom de Meta: `cd[value]`, `cd[currency]`, `ud[em]`…
 * (el `[` es la marca de Meta para datos del evento).
 */
function pickPrefixed(params: Record<string, string>, prefixes: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    const prefix = prefixes.find((candidate) => key.startsWith(candidate));
    if (prefix) out[key.slice(prefix.length).replace(/\]$/, '')] = value;
  }
  return out;
}

/** Claves sueltas que sí son evidencia del hit (id de evento, cookies, URLs). */
function elegir(params: Record<string, string>, claves: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const clave of claves) {
    if (params[clave] !== undefined) out[clave] = params[clave];
  }
  return out;
}
