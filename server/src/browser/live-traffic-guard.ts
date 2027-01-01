/**
 * Guarda de tráfico de la validación en vivo del Catálogo (`runLiveCheck`).
 *
 * La validación hace acciones reales en el sitio PUBLICADO del cliente. Sin
 * esta guarda, cada validación mandaría hits reales a sus plataformas (GA4,
 * Google Ads, Floodlight, Meta, TikTok, LinkedIn, X, Bing, Clarity) y podría
 * enviar formularios o compras de verdad. Con ella:
 *
 * 1. **Hits de plataforma**: se capturan (URL, método, cuerpo y tipo) para
 *    verificarlos y se ABORTAN antes de salir, así que nunca llegan a la
 *    plataforma. Las librerías (`gtag/js`, `fbevents.js`, `bat.js`…) sí cargan:
 *    sin ellas no habría hit que verificar.
 * 2. **Efectos en el propio sitio**: todo request que no sea GET/HEAD/OPTIONS
 *    (envío de formulario, `fetch` POST al backend del sitio, carrito, pago)
 *    se aborta y queda registrado. Si el evento dependía de esa respuesta, la
 *    validación no puede concluir. Entonces se repite con `answerSiteWrites`:
 *    el navegador contesta esos envíos con un éxito inventado, sin que salgan.
 * 3. **`navigator.sendBeacon`**: se reemplaza por un `fetch` con `keepalive`
 *    para que pase por la misma intercepción (Playwright no siempre ve los
 *    beacons). Los service workers se bloquean al crear el contexto y los
 *    `SharedWorker` se quitan de la página: enviarían por fuera de la intercepción.
 * 4. **Redirecciones y envíos al salir de la página**: la intercepción no los ve. Se
 *    miran por CDP; si esa vigilancia no se puede poner, la prueba no empieza.
 *
 * Lo que sigue pudiendo tener efecto en el sitio: requests GET con efectos
 * (por ejemplo, un enlace «agregar al carrito» por GET) y lo que el propio
 * servidor registre al servir la página (visitas en sus logs). Las
 * WebSockets no pasan por esta intercepción.
 */
import type { Browser, BrowserContext, Request, Route } from 'playwright';
import { knownThirdPartyVendor } from '../tracking/catalog.js';
import { TRACKING_PROVIDERS } from '../tracking/providers/index.js';
import { hostnameOf, pathnameOf } from '../tracking/providers/shared.js';
import type { NetworkCall } from './types.js';

/** Hosts de las plataformas: los de la detección por red más los de conversión de Google que no tienen provider propio. */
const PLATFORM_HOSTS = [
  ...new Set([
    ...TRACKING_PROVIDERS.flatMap((provider) => provider.hosts),
    'doubleclick.net',
    'googlesyndication.com',
    'googletagmanager.com',
    'ads.linkedin.com',
    'ads-twitter.com',
  ]),
].map((host) => host.toLowerCase());

/** `google.com` sirve de todo: solo se cortan sus rutas de medición y conversión. */
const GOOGLE_HIT_PATHS = ['/ccm/', '/pagead/', '/measurement/', '/rmkt/', '/ads/'];

/** Recursos que son la librería de la plataforma, no un envío de datos. */
const LIBRARY_RESOURCE_TYPES = new Set(['script', 'stylesheet', 'font']);

/** Envíos que algunas plataformas hacen con una etiqueta `<script>` (por ejemplo, Google Ads con `fmt=4`). */
const SCRIPT_HIT_PATH =
  /\/pagead\/(1p-|viewthrough)?conversion\/|\/i\/adsct|\/collect$|^\/tr\/?$|^\/action\/|^\/activityi?;|^\/api\/v\d+\//;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostMatches(hostname: string, host: string): boolean {
  return hostname === host || hostname.endsWith(`.${host}`);
}

/** La librería de una plataforma: que cargue no prueba que el tag haya enviado algo. */
export function isPlatformLibrary(url: string, resourceType: string | undefined): boolean {
  if (!resourceType || !LIBRARY_RESOURCE_TYPES.has(resourceType)) return false;
  const hostname = hostnameOf(url);
  return Boolean(
    hostname && PLATFORM_HOSTS.some((host) => hostMatches(hostname, host)) && !isPlatformHitRequest(url, resourceType)
  );
}

/**
 * ¿Es un envío de datos a una plataforma? Incluye los endpoints de GA4 servidos
 * desde otro dominio (`/g/collect`, `/j/collect`, `/mp/collect`).
 */
export function isPlatformHitRequest(url: string, resourceType: string): boolean {
  const hostname = hostnameOf(url);
  if (!hostname) return false;
  const path = pathnameOf(url);
  if (LIBRARY_RESOURCE_TYPES.has(resourceType) && !(resourceType === 'script' && SCRIPT_HIT_PATH.test(path)))
    return false;
  if (/\/(g|j|mp)\/collect$/.test(path)) return true;
  if (hostMatches(hostname, 'google.com') || /^(www\.)?google\.[a-z.]+$/.test(hostname)) {
    return GOOGLE_HIT_PATHS.some((prefix) => path.startsWith(prefix));
  }
  return PLATFORM_HOSTS.some((host) => hostMatches(hostname, host));
}

/** ¿Puede tener efectos en el sitio (o en otro servicio)? Todo lo que no sea una lectura. */
export function isSideEffectRequest(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export interface LiveTrafficLog {
  /** Hits de plataforma capturados y abortados. */
  blockedPlatformHits: Array<{ method: string; url: string }>;
  /** Requests con posibles efectos en el sitio, abortados. Solo origen y ruta: sin query ni cuerpo. */
  blockedSiteRequests: Array<{ method: string; url: string }>;
  /** Lo pone quien prueba al empezar las acciones: lo que el sitio envía al cargar lo envía con cualquier visita. */
  isActing: boolean;
  /** Desde entonces salió un envío que no se cortó ni se simuló. Las herramientas de análisis no cuentan. */
  sentToSite: boolean;
}

function withoutQuery(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

/**
 * Reemplaza `sendBeacon` por un `fetch` con `keepalive` (misma semántica de
 * «enviar aunque la página se descargue»), para que la intercepción lo vea, y quita
 * `SharedWorker`, cuyos pedidos no pasan por ella.
 * Autocontenida: Playwright la serializa a la página.
 */
function closeSideChannels(): void {
  delete (globalThis as { SharedWorker?: unknown }).SharedWorker;
  const nav = navigator as Navigator & { sendBeacon?: (url: string, data?: BodyInit | null) => boolean };
  if (typeof nav.sendBeacon !== 'function') return;
  nav.sendBeacon = (url: string, data?: BodyInit | null) => {
    try {
      void fetch(url, {
        method: 'POST',
        body: data ?? null,
        keepalive: true,
        mode: 'no-cors',
        credentials: 'include',
      }).catch(() => {});
    } catch {
      // Igual se informa como enviado: la página no debe cambiar de comportamiento.
    }
    return true;
  };
}

/** Una escritura que la intercepción de su contexto dejó salir. */
interface PassedWrite {
  key: string;
  at: number;
}

const PASSED_WRITE_MS = 2_000;
const writeKey = (method: string, url: string, body?: string | null) => `${method} ${url} ${body ?? ''}`;
/** Las escrituras que cada guarda del navegador debe dejar pasar, porque otro contexto ya las dejó salir. */
const guardsOf = new WeakMap<Browser, Set<PassedWrite[]>>();

/**
 * Última revisión antes de salir. La intercepción de Playwright no ve los saltos de una redirección ni lo que una
 * página envía al irse (`pagehide`, `visibilitychange`), que es cuando varias plataformas mandan lo pendiente. La
 * sesión es la del navegador porque la de una página no ve el primer pedido de una ventana nueva, el de un iframe
 * de otro sitio ni lo que sale con la página ya cerrada. Lo que la intercepción corta o contesta no llega aquí.
 *
 * Por eso ve también los pedidos de los demás contextos: el inventario mira varios a la vez, y el que frena sus
 * escrituras no puede frenar las que necesita otro para cargar. `passedElsewhere` trae las que ese otro ya aprobó.
 */
async function guardLastExit(
  context: BrowserContext,
  passedElsewhere: PassedWrite[],
  mustStop: (request: { url: string; method: string; body?: string; resourceType: string }) => boolean
): Promise<void> {
  const browser = context.browser()!;
  const session = await browser.newBrowserCDPSession();
  const guards = guardsOf.get(browser) ?? new Set();
  guardsOf.set(browser, guards.add(passedElsewhere));
  session.on('Fetch.requestPaused', ({ requestId, resourceType, request }) => {
    const { url, method, postData: body } = request;
    const answer = mustStop({ url, method, body, resourceType: resourceType.toLowerCase() })
      ? session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
      : session.send('Fetch.continueRequest', { requestId });
    // La página pudo cerrarse antes.
    void answer.catch(() => {});
  });
  await session.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  context.on('close', () => {
    guards.delete(passedElsewhere);
    void session.detach().catch(() => {});
  });
}

/**
 * Instala la guarda en el contexto. Registrarla DESPUÉS de las demás rutas
 * (`installNavigationDelay`): en Playwright gana la última registrada, y lo
 * que esta deja pasar sigue hacia las anteriores con `route.fallback()`.
 */
export async function installLiveTrafficGuard(
  context: BrowserContext,
  networkCalls: NetworkCall[],
  {
    blockSiteWrites = true,
    answerSiteWrites = false,
    isHoldingWrites = () => false,
  }: {
    blockSiteWrites?: boolean;
    answerSiteWrites?: boolean;
    /** Quien frena las escrituras solo por momentos, con su propia intercepción, lo dice aquí para lo que esa no ve. */
    isHoldingWrites?: () => boolean;
  } = {}
): Promise<LiveTrafficLog> {
  const log: LiveTrafficLog = { blockedPlatformHits: [], blockedSiteRequests: [], isActing: false, sentToSite: false };
  await context.addInitScript(closeSideChannels);
  const recordHit = ({ url, method, body, resourceType }: Omit<NetworkCall, 'timestamp'>): void => {
    const recent = networkCalls.filter((call) => call.url === url && Date.now() - call.timestamp < 2000);
    const existing =
      recent.find((call) => body !== undefined && call.body === body) ?? recent.find((call) => !call.body);
    if (existing) {
      existing.body ??= body;
      existing.resourceType ??= resourceType;
    } else {
      networkCalls.push({ url, method, timestamp: Date.now(), body, resourceType });
    }
    log.blockedPlatformHits.push({ method, url: withoutQuery(url) });
  };
  const noteSiteWrite = (url: string): void => {
    if (log.isActing && !knownThirdPartyVendor(hostnameOf(url) ?? '')) log.sentToSite = true;
  };
  const passedElsewhere: PassedWrite[] = [];
  const wasPassedElsewhere = (key: string): boolean => {
    const index = passedElsewhere.findIndex((write) => write.key === key && Date.now() - write.at < PASSED_WRITE_MS);
    return index >= 0 && passedElsewhere.splice(index, 1).length > 0;
  };
  /** Avisa a las guardas de los demás contextos, que verán este pedido sin saber de quién es. */
  const announce = (key: string): void => {
    const at = Date.now();
    for (const passed of guardsOf.get(context.browser()!) ?? []) {
      if (passed === passedElsewhere) continue;
      while (passed[0] && at - passed[0].at >= PASSED_WRITE_MS) passed.shift();
      passed.push({ key, at });
    }
  };
  await guardLastExit(context, passedElsewhere, (request) => {
    if (isPlatformHitRequest(request.url, request.resourceType)) {
      recordHit(request);
      return true;
    }
    if (!isSideEffectRequest(request.method)) return false;
    if (wasPassedElsewhere(writeKey(request.method, request.url, request.body))) return false;
    if (blockSiteWrites) log.blockedSiteRequests.push({ method: request.method, url: withoutQuery(request.url) });
    else if (!isHoldingWrites()) noteSiteWrite(request.url);
    return blockSiteWrites || isHoldingWrites();
  });

  await context.route('**/*', async (route: Route) => {
    const request = route.request();
    const url = request.url();
    const method = request.method();
    const resourceType = request.resourceType();

    if (isPlatformHitRequest(url, resourceType)) {
      // Se guarda tal cual para el análisis (`tracking/`): el cuerpo es donde
      // viajan el evento y los parámetros de GA4, TikTok, etc.
      recordHit({ url, method, body: request.postData() ?? undefined, resourceType });
      await route.abort('blockedbyclient');
      return;
    }

    if (blockSiteWrites && isSideEffectRequest(method)) {
      log.blockedSiteRequests.push({ method, url: withoutQuery(url) });
      // Una navegación se corta siempre: contestarla cambiaría la página por la respuesta inventada.
      if (!answerSiteWrites || request.isNavigationRequest()) return route.abort('blockedbyclient');
      const origin = request.headers().origin;
      // La página pudo cerrarse antes de recibirla.
      await route
        .fulfill({
          status: 200,
          contentType: 'application/json',
          headers: origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {},
          body: '{"success":true,"ok":true,"status":"success"}',
        })
        .catch(() => {});
      return;
    }

    if (isSideEffectRequest(method)) {
      noteSiteWrite(url);
      announce(writeKey(method, url, request.postData()));
    }
    await route.fallback();
  });

  return log;
}

/**
 * Mientras `isHolding`, ningún pedido que escriba ni mensaje por WebSocket llega al servidor. Sirve
 * para actuar en una página que ya cargó sin que la acción tenga efecto. Se registra antes que las
 * respuestas simuladas, para que estas sigan contestando.
 */
export async function installWriteHold(context: BrowserContext) {
  const hold = { isHolding: false, held: new WeakSet<Request>(), heldMessages: 0 };
  await context.route('**/*', async (route: Route) => {
    const request = route.request();
    if (
      !hold.isHolding ||
      !isSideEffectRequest(request.method()) ||
      isPlatformHitRequest(request.url(), request.resourceType())
    )
      return route.fallback();
    hold.held.add(request);
    // Abortar así una navegación deja la página como estaba.
    await route.abort(request.isNavigationRequest() ? 'aborted' : 'blockedbyclient');
  });
  await context.routeWebSocket(/.*/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (hold.isHolding) hold.heldMessages += 1;
      else server.send(message);
    });
  });
  return hold;
}

/**
 * Quita los requests fallidos y los errores de consola que causó la propia
 * guarda: no son un problema de la página y confundirían el motivo del fallo.
 */
export function withoutGuardFailures(entries: string[]): string[];
export function withoutGuardFailures(entries: string[] | undefined): string[] | undefined;
export function withoutGuardFailures(entries: string[] | undefined): string[] | undefined {
  return entries?.filter((entry) => !/blockedbyclient|ERR_BLOCKED_BY_CLIENT/i.test(entry));
}
