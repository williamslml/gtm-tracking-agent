/**
 * Providers de LinkedIn y X/Twitter Ads (ver tracking/types.ts).
 *
 * **LinkedIn** (`px.ads.linkedin.com/collect`): cuenta = `pid` (Partner ID),
 * evento = `conversionId`. En LinkedIn la conversión se identifica por su ID, no
 * por un nombre de evento — mismo criterio que nuestro catálogo de destinos.
 * Patrón y diccionario de Omnibug (MIT).
 *
 * **X/Twitter Ads**: el pixel clásico (el que envuelven las plantillas OFICIALES
 * de la galería `owners/twitter/templates/google-tag-manager-base-tag` y
 * `.../event-tag`) manda la librería
 * `static.ads-twitter.com/uwt.js` y los hits a `analytics.twitter.com/i/adsct`
 * con `txn_id` (Pixel ID) y `p_id` (identificador de página/evento, ej.
 * `TwitterPageView`, `TwitterPurchase`), más `tw_sale_amount`/`tw_order_quantity`
 * en conversiones. Se detecta por host+path+`txn_id`; el valor de `p_id` se
 * reporta como evento tal cual (no se fuerza un enum: el vendor no publica una
 * lista cerrada como Meta/TikTok).
 */
import type { TrackingProvider } from '../types.js';
import { firstParam, matchHost, matchParams, matchPath, pathnameOf, scoreMatch, hostnameOf, pick } from './shared.js';

const LINKEDIN_HOSTS = ['px.ads.linkedin.com', 'snap.licdn.com'];

export const linkedinProvider: TrackingProvider = {
  platform: 'linkedin',
  label: 'LinkedIn',
  category: 'advertising',
  hosts: LINKEDIN_HOSTS,
  match(request, payload) {
    const host = matchHost(LINKEDIN_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/collect'], pathnameOf(request.url));
    if (!path) return null;
    const params = matchParams(payload.params, { pid: /^\d{4,}$/ });
    const extras = payload.params.conversionId ? ['conversion:' + payload.params.conversionId] : [];
    return scoreMatch({ host, path, params, extras });
  },
  parse(_request, payload) {
    return {
      accountId: firstParam(payload.params, ['pid']),
      event: firstParam(payload.params, ['conversionId']),
      params: pick(payload.params, ['fmt', 'url', 'time', 'li_fat_id', 'cuid']),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    if (!hit.accountId) problems.push('El envío de LinkedIn no trae `pid` (Partner ID)');
    else if (!/^\d{4,}$/.test(hit.accountId)) problems.push(`Partner ID con forma inesperada: ${hit.accountId}`);
    return problems;
  },
};

const X_HOSTS = ['analytics.twitter.com', 't.co', 'static.ads-twitter.com'];

export const xAdsProvider: TrackingProvider = {
  platform: 'x_ads',
  label: 'X/Twitter Ads',
  category: 'advertising',
  hosts: X_HOSTS,
  match(request, payload) {
    const host = matchHost(X_HOSTS, hostnameOf(request.url));
    if (!host) return null;
    const path = matchPath(['/i/adsct', '/uwt.js'], pathnameOf(request.url));
    if (!path) return null;
    const params = matchParams(payload.params, { txn_id: /^[\w]{5,}$/, p_id: /^[\w:{}.|+-]{2,}$/ });
    const extras = path.includes('uwt.js') ? ['libreria'] : [];
    return scoreMatch({ host, path, params, extras });
  },
  parse(request, payload) {
    return {
      accountId: firstParam(payload.params, ['txn_id']),
      // La carga de `uwt.js` NO es un evento: queda sin nombre y
      // marcada con `libreria`, para no contaminar el vocabulario de eventos.
      event: pathnameOf(request.url).includes('uwt.js') ? null : firstParam(payload.params, ['p_id']),
      params: pick(payload.params, ['tw_sale_amount', 'tw_order_quantity', 'twclid', 'amount', 'currency', 'section']),
    };
  },
  validate(hit) {
    const problems: string[] = [];
    // La carga de la librería no lleva ninguno de los dos.
    if (hit.event && !hit.accountId)
      problems.push('El envío de X Ads trae `p_id` (evento de página) pero no el Pixel ID (`txn_id`)');
    if (hit.bodyReadable && !hit.event) problems.push('El envío de X Ads no trae `p_id` (página/evento)');
    return problems;
  },
};
