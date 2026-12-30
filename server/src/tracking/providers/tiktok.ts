/**
 * Provider de TikTok Pixel (ver tracking/types.ts).
 *
 * Dos generaciones de hits, ambas reales:
 *  - **API v1/v2** (`analytics.tiktok.com/api/v1/track`, POST JSON con
 *    `event` + `context.pixel.code`): el formato del `sdk.js` actual que usa
 *    nuestra plantilla de base. El cuerpo es obligatorio: sin cuerpo legible no
 *    hay evento (es el caso donde un POST abortado por la navegación deja el hit
 *    sin verificar, y hay que decirlo así, no como "no disparó").
 *  - **i18n** (`analytics.tiktok.com/i18n/pixel/events?event=...&sdkid=...`): el
 *    formato viejo de GET, que sigue apareciendo en contenedores existentes.
 *
 * Patrón base y convención de `context.pixel.code` tomados de Omnibug (MIT);
 * la lista de eventos nativos sale de NUESTRO catálogo (`PLATFORM_NATIVE_EVENTS`),
 * que ya estaba verificado contra la plantilla oficial.
 */
import { PLATFORM_NATIVE_EVENTS } from '../../gtm/platform-catalog.js';
import type { TrackingProvider } from '../types.js';
import { firstParam, matchHost, matchParams, matchPath, pathnameOf, scoreMatch, hostnameOf } from './shared.js';

const TIKTOK_HOSTS = ['analytics.tiktok.com'];
// El píxel manda a `/api/v2/pixel`, no a `/track`. Se listan las dos generaciones.
const TIKTOK_PATHS = [
  '/api/v1/pixel',
  '/api/v2/pixel',
  '/api/v1/track',
  '/api/v2/track',
  '/i18n/pixel/events',
  '/i18n/pixel/track',
];

export const tiktokProvider: TrackingProvider = {
  platform: 'tiktok',
  label: 'TikTok',
  category: 'advertising',
  hosts: TIKTOK_HOSTS,
  knownEvents: PLATFORM_NATIVE_EVENTS.tiktok,
  match(request, payload) {
    const host = matchHost(TIKTOK_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    // `events.js` es la librería del píxel: comparte la ruta de los envíos y no manda ningún evento.
    if (pathnameOf(request.url).endsWith('.js')) return null;
    const path = matchPath(TIKTOK_PATHS, pathnameOf(request.url));
    if (!path) return null;
    const params = matchParams(payload.params, {
      event: /^[A-Za-z][\w]{2,}$/,
      'context.pixel.code': /^[A-Z0-9]{10,}$/,
      sdkid: /^[A-Z0-9]{10,}$/,
    });
    const extras = path.includes('/api/') ? ['api-moderna'] : [];
    return scoreMatch({ host, path, params, extras });
  },
  parse(_request, payload) {
    return {
      accountId: firstParam(payload.params, ['context.pixel.code', 'sdkid', 'pixel_code']),
      event: firstParam(payload.params, ['event']),
      params: pickEventParams(payload.params),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.bodyReadable) {
      problems.push('No se pudo leer el envío de TikTok: no se comprobaron el evento ni sus parámetros');
    }
    if (!hit.accountId) problems.push('El envío de TikTok no trae Pixel ID (`context.pixel.code`/`sdkid`)');
    if (hit.bodyReadable && !hit.event) problems.push('El envío de TikTok no trae `event`');
    return problems;
  },
};

function pickEventParams(params: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    // Se excluye lo que ya se reporta como cuenta/evento y la metadata de contexto.
    if (key === 'event' || key.startsWith('context.')) continue;
    if (key.startsWith('properties.')) {
      out[key.slice('properties.'.length)] = value;
      continue;
    }
    if (key.startsWith('event.')) {
      out[key.slice('event.'.length)] = value;
      continue;
    }
    if (['sdkid', 'pixel_code', 'timestamp', 'analytics_uniq_id'].includes(key)) continue;
    out[key] = value;
  }
  return out;
}
