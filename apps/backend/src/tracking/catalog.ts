/**
 * Catálogo de hosts de terceros (ver tracking/types.ts).
 *
 * Dos usos:
 *  1. **Nuestras plataformas**: el registry arma el mapa host→provider desde los
 *     providers (única fuente, nunca duplicada acá).
 *  2. **Vendors conocidos que no cubrimos**: sirve para que el reporte del QA
 *     pueda decir "se vio Hotjar (no configurado)" en vez de tratarlo como un
 *     desconocido cualquiera. Es una lista CORTA y deliberadamente extensible
 *     (hosts públicos de cada vendor, sin lógica); el alcance aprobado del
 *     catálogo de detección son nuestras 9 plataformas + X Ads, esto solo pone
 *     nombre a lo que aparece de más.
 */
const KNOWN_OTHER_VENDORS: Array<{ host: string; label: string }> = [
  { host: 'googletagmanager.com', label: 'Google Tag Manager (contenedor)' },
  { host: 'hotjar.com', label: 'Hotjar' },
  { host: 'hs-scripts.com', label: 'HubSpot' },
  { host: 'hs-analytics.net', label: 'HubSpot' },
  { host: 'segment.com', label: 'Segment' },
  { host: 'segment.io', label: 'Segment' },
  { host: 'mxpnl.com', label: 'Mixpanel' },
  { host: 'amplitude.com', label: 'Amplitude' },
  { host: 'fullstory.com', label: 'FullStory' },
  { host: 'intercom.io', label: 'Intercom' },
  { host: 'optimizely.com', label: 'Optimizely' },
  { host: 'crazyegg.com', label: 'Crazy Egg' },
  { host: 'visualwebsiteoptimizer.com', label: 'VWO' },
  { host: 'yandex.ru', label: 'Yandex Metrica' },
  { host: 'plausible.io', label: 'Plausible' },
  { host: 'matomo.cloud', label: 'Matomo' },
  { host: 'ads-twitter.com', label: 'X/Twitter (librería)' },
  { host: 'sc-static.net', label: 'Snapchat' },
  { host: 'pinimg.com', label: 'Pinterest' },
  { host: 'redditstatic.com', label: 'Reddit' },
  { host: 'criteo.net', label: 'Criteo' },
  { host: 'tiqcdn.com', label: 'Tealium' },
  { host: 'adobedtm.com', label: 'Adobe (Launch/DTM)' },
  { host: 'omtrdc.net', label: 'Adobe Analytics' },
  { host: 'demdex.net', label: 'Adobe Audience Manager' },
  { host: 'doubleclick.net', label: 'Google (doubleclick)' },
  { host: 'cloudflareinsights.com', label: 'Cloudflare Insights' },
  { host: 'sentry.io', label: 'Sentry' },
  { host: 'js.stripe.com', label: 'Stripe' },
  { host: 'fonts.googleapis.com', label: 'Google Fonts' },
];

/** ¿Ese host pertenece a un vendor conocido que NO cubrimos con provider propio? */
export function knownThirdPartyVendor(hostname: string): string | null {
  const host = hostname.toLowerCase();
  for (const vendor of KNOWN_OTHER_VENDORS) {
    if (host === vendor.host || host.endsWith(`.${vendor.host}`)) return vendor.label;
  }
  return null;
}

/**
 * Hosts que no son de tracking y no tiene sentido reportar como "llamadas no
 * reconocidas" (infra, CDN genérico, los propios proveedores de analytics de
 * plataforma). Evita que el reporte se llene de ruido y tape lo importante.
 */
const IGNORED_FOR_UNKNOWN: readonly string[] = [
  'cloudflare.com',
  'cloudflareinsights.com',
  // Infra de TikTok (enriquecimiento IPv6), no es un hit de tracking.
  'tiktokw.us',
  'googleapis.com',
  'gstatic.com',
  'googleusercontent.com',
  'jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'bunny.net',
  'cloudfront.net',
  'vercel.app',
  'lovable.app',
];

export function isIgnorableThirdParty(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return IGNORED_FOR_UNKNOWN.some((candidate) => host === candidate || host.endsWith(`.${candidate}`));
}
