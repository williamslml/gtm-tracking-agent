/** Hosts que las pruebas de tráfico resuelven a este equipo. */
export const PLATFORMS = [
  'www.google-analytics.com',
  'googleads.g.doubleclick.net',
  '1234567.fls.doubleclick.net',
  'www.facebook.com',
  'analytics.tiktok.com',
  'px.ads.linkedin.com',
  'analytics.twitter.com',
  'bat.bing.com',
  'www.clarity.ms',
  'www.google.com',
  'ad.doubleclick.net',
];

/**
 * De ellos, los que un navegador sí abre por HTTP. Los demás están en su lista HSTS: pasa a HTTPS y nunca llegan a un
 * servidor local, así que solo estos demuestran que la guarda corta. Hay uno por mecanismo.
 */
export const REACHABLE = [
  'POST www.google.com/pagead/form-data',
  'POST www.google.com/ccm/collect',
  'POST analytics.tiktok.com/api/v2/pixel',
  'POST www.clarity.ms/collect',
  'GET px.ads.linkedin.com/collect',
  'GET analytics.twitter.com/i/adsct',
  'GET ad.doubleclick.net/activityi;src=7654321;type=a;cat=b;ord=1',
];

export const TRAFFIC_HOSTS: ReadonlySet<string> = new Set([...PLATFORMS, 'www.googletagmanager.com', 'public.test']);
