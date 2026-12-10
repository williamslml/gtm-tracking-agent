/**
 * Hooks de JS para el QA de navegador (capa propia de detección).
 *
 * **Por qué existe**: la detección por red sola no alcanza. Hay píxeles que
 * deciden no emitir el hit (verificado con Meta el 2026-09-19: el pixel carga,
 * crea `_fbp`, consume la cola de `fbq` y no manda `facebook.com/tr`), y hay
 * eventos que viajan en cuerpos ilegibles porque la navegación los aborta. La
 * forma de ver TODOS los eventos es enganchar los globals del SDK en el **main
 * world** de la página del QA: cada `fbq('track', …)`, `ttq.track(…)`,
 * `uetq.push(['event', …])`, `twq('track', …)`, `lintrk('track', {…})`,
 * `clarity('event', …)` y `gtag('event', …)` queda registrado con sus argumentos.
 *
 * **De dónde salió la idea**: la extensión de detección que revisó el usuario
 * (carpeta `Downloads/Extensiones`) hace exactamente esto por plataforma
 * (`detection/js-hook-engine.ts` + `detection/config.ts`: trampa
 * `Object.defineProperty` con getter/setter para globals que aparecen tarde,
 * polling de respaldo si la propiedad no es configurable, y escaneo de las colas
 * ya encoladas). Esa extensión **no declara licencia** (sin `LICENSE`, sin campo
 * `license` en `package.json`/`manifest.json`), así que se tomaron **ideas y
 * convenciones de argumentos**, no código: la implementación de acá es propia.
 *
 * **Relación con la red** (`tracking/providers/*`): son dos fuentes del mismo
 * evento. El hit de red manda cuando existe; el hook manda cuando el hit no sale
 * o sale ilegible. `analyzeTrackingRequests` une las dos y descarta el duplicado
 * obvio (misma plataforma + misma cuenta + mismo evento).
 */
import type { TrackingHit, TrackingPlatform } from './types.js';
import { TRACKING_PROVIDERS } from './providers/index.js';

/** Etiqueta legible de cada plataforma, tomada del provider correspondiente. */
const ETIQUETAS: Record<string, string> = Object.fromEntries(
  TRACKING_PROVIDERS.map((provider) => [provider.platform, provider.label])
);
const CATEGORIAS: Record<string, TrackingHit['category']> = Object.fromEntries(
  TRACKING_PROVIDERS.map((provider) => [provider.platform, provider.category])
);
/** URL de la llamada que se está analizando (se usa como `request.url` del hit). */
let paginaActual = '';

/** Global donde el script inyectado deja las llamadas capturadas. */
export const QA_JS_HOOKS_KEY = '__qaHooks';

/** Una llamada a un global de SDK observada en la página. */
export interface QaJsCall {
  /** Global enganchado (`fbq`, `ttq`, `uetq`, `lintrk`, `twq`, `clarity`, `gtag`). */
  target: string;
  /**
   * `call` cuando el global es una función (el comando va en `args[0]`), o el
   * nombre del método cuando es un objeto (`ttq.track`, `clarity.event`).
   */
  method: string;
  args: unknown[];
  ts: number;
  /** URL de la página donde se hizo la llamada (evidencia del hit). */
  pageUrl?: string;
}

/** Confianza de un hit visto por hook: es evidencia directa, no una inferencia. */
export const JS_HIT_CONFIDENCE = 0.9;

/**
 * Instala los hooks en el **main world** de la página. Se pasa como función a
 * `context.addInitScript(...)`, así que tiene que ser **completamente
 * autocontenida**: Playwright serializa el cuerpo con `toString()` y las
 * constantes del módulo NO existen del lado de la página (el error real fue
 * `ReferenceError: MAX_LLAMADAS is not defined` dentro de la llamada del SDK, que
 * se veía como "0 llamadas capturadas" y, además, rompía el propio tag).
 */
export function installQaJsHooks(): void {
  /** Tope de llamadas guardadas por sesión (una página no genera más que esto). */
  const MAX_LLAMADAS = 500;
  /** Profundidad y ancho al serializar argumentos (evita objetos gigantes/circular). */
  const MAX_PROFUNDIDAD = 6;
  const MAX_CLAVES = 40;

  const win = globalThis as unknown as Record<string, unknown>;
  if (win['__qaHooksInstalled']) return;
  win['__qaHooksInstalled'] = true;

  const store: QaJsCall[] = [];
  win['__qaHooks'] = store;

  // La página del QA navega (un click que cambia de ruta es lo normal): el
  // documento se reemplaza y con él se perderían las llamadas ya capturadas, así
  // que la lista se espeja en `sessionStorage` (mismo origen, sobrevive a la
  // navegación) y al reinstalar el hook se rehidrata.
  const clave = '__qaHooks';
  try {
    const previo = sessionStorage.getItem(clave);
    if (previo) store.push(...(JSON.parse(previo) as QaJsCall[]));
  } catch {
    // Sin storage disponible (contexto raro): se sigue con memoria sola.
  }

  const limpiar = (valor: unknown, profundidad = 0): unknown => {
    if (valor === null || valor === undefined) return valor;
    const tipo = typeof valor;
    if (tipo === 'function' || tipo === 'symbol' || tipo === 'bigint') return String(valor);
    if (tipo !== 'object') return valor;
    if (valor instanceof Date) return valor.toISOString();
    if (valor instanceof RegExp) return String(valor);
    if (profundidad >= MAX_PROFUNDIDAD) return '(profundo)';
    if (Array.isArray(valor)) return valor.slice(0, MAX_CLAVES).map((item) => limpiar(item, profundidad + 1));
    const salida: Record<string, unknown> = {};
    let claves = 0;
    for (const clave of Object.keys(valor as Record<string, unknown>)) {
      if (claves >= MAX_CLAVES) break;
      claves += 1;
      try {
        salida[clave] = limpiar((valor as Record<string, unknown>)[clave], profundidad + 1);
      } catch {
        // Propiedades que revientan al leerse (getters) no rompen la captura.
      }
    }
    return salida;
  };

  const registrar = (target: string, method: string, args: unknown[]): void => {
    if (store.length >= MAX_LLAMADAS) return;
    store.push({
      target,
      method,
      args: limpiar(args) as unknown[],
      ts: Date.now(),
      pageUrl: typeof location !== 'undefined' ? location.href : '',
    });
    try {
      sessionStorage.setItem(clave, JSON.stringify(store));
    } catch {
      // Cuota o storage bloqueado: la memoria alcanza para el documento actual.
    }
  };

  const MARCAS = '__qaHooksWired';

  const engancharFuncion = (nombre: string, original: (...args: unknown[]) => unknown): unknown => {
    if ((original as unknown as Record<string, unknown>)[MARCAS]) return original;
    const envuelto = function (this: unknown, ...args: unknown[]) {
      registrar(nombre, 'call', args);
      return original.apply(this, args);
    } as unknown as Record<string, unknown>;
    // El SDK lee/escribe propiedades de su propio global (`callMethod`, `queue`,
    // `loaded`): se copian para no romperlo.
    for (const clave of Object.keys(original)) {
      try {
        envuelto[clave] = (original as unknown as Record<string, unknown>)[clave];
      } catch {
        // Propiedad no copiable: se ignora.
      }
    }
    envuelto[MARCAS] = nombre;
    return envuelto;
  };

  const engancharCola = (nombre: string, cola: unknown[], sufijo: string): void => {
    const originalPush = cola.push.bind(cola);
    if ((originalPush as unknown as Record<string, unknown>)[MARCAS]) return;
    (cola as unknown as Record<string, unknown>).push = Object.assign(
      function (this: unknown, ...items: unknown[]) {
        registrar(nombre, 'push' + sufijo, items);
        return originalPush.apply(this, items);
      },
      { [MARCAS]: nombre + '.push' }
    );
    // Los comandos ya encolados antes de enganchar (p. ej. `uetq.push(['config',
    // id])` del tag base) también cuentan: se emiten al instalar el hook.
    for (const item of cola.slice()) registrar(nombre, 'push' + sufijo, [item]);
  };

  const engancharObjeto = (nombre: string, objeto: Record<string, unknown>, metodos: string[]): void => {
    if (objeto[MARCAS]) return;
    objeto[MARCAS] = nombre;
    const lista = metodos.length ? metodos : ['push', 'call'];
    for (const metodo of lista) {
      const valor = objeto[metodo];
      if (typeof valor === 'function') {
        objeto[metodo] = engancharFuncion(nombre + '.' + metodo, valor as (...args: unknown[]) => unknown);
      } else if (Array.isArray(valor)) {
        engancharCola(nombre, valor, '.' + metodo);
      }
    }
    for (const extra of ['_queue', 'q', 'queue']) {
      const cola = objeto[extra];
      if (Array.isArray(cola)) engancharCola(nombre, cola, '.' + extra);
    }
  };

  const engancharValor = (nombre: string, valor: unknown, metodos: string[]): unknown => {
    if (valor === null || valor === undefined) return valor;
    if (typeof valor === 'function') return engancharFuncion(nombre, valor as (...args: unknown[]) => unknown);
    if (Array.isArray(valor)) {
      engancharCola(nombre, valor, '');
      return valor;
    }
    if (typeof valor === 'object') {
      engancharObjeto(nombre, valor as Record<string, unknown>, metodos);
      return valor;
    }
    return valor;
  };

  const OBJETIVOS: Array<{ target: string; methods: string[] }> = [
    { target: 'fbq', methods: ['init', 'track', 'trackCustom', 'trackSingle', 'trackSingleCustom'] },
    { target: 'ttq', methods: ['track', 'page', 'load', 'identify'] },
    { target: 'uetq', methods: [] },
    { target: 'lintrk', methods: ['track', 'tracking'] },
    { target: 'twq', methods: ['init', 'track'] },
    { target: 'clarity', methods: ['event', 'set', 'identify', 'upgrade'] },
    { target: 'gtag', methods: [] },
  ];

  /**
   * Engancha el global con `defineProperty` (getter/setter) y polling de
   * respaldo.
   *
   * `defineProperty` es lo que da **captura inmediata**: el tag de GTM crea el
   * global y lo usa en el mismo tick, así que un polling que reacciona 25 ms
   * después llega tarde. El setter engancha el valor apenas se asigna. El polling
   * queda para el caso en que la propiedad no sea configurable.
   */
  const engancharGlobal = (nombre: string, metodos: string[]): void => {
    const enganchar = (valor: unknown): unknown => engancharValor(nombre, valor, metodos);

    try {
      let actual: unknown = win[nombre];
      if (actual !== undefined) actual = enganchar(actual);
      Object.defineProperty(win, nombre, {
        configurable: true,
        enumerable: true,
        get() {
          return actual;
        },
        set(valor: unknown) {
          actual = enganchar(valor);
        },
      });
      return;
    } catch {
      // Propiedad no configurable: se reintenta con polling.
    }

    const reintentar = (): boolean => {
      const valor = win[nombre];
      if (valor === undefined) return false;
      try {
        win[nombre] = enganchar(valor);
      } catch {
        // Propiedad de solo lectura: se deja como está (la red sigue cubriendo).
      }
      return true;
    };
    if (reintentar()) return;
    let intentos = 0;
    const timer = setInterval(() => {
      if (reintentar() || ++intentos > 400) clearInterval(timer);
    }, 25);
  };

  for (const objetivo of OBJETIVOS) engancharGlobal(objetivo.target, objetivo.methods);
}

/** Texto de los argumentos, para leerlos como si fueran parámetros de un hit. */
function texto(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'string') return valor;
  if (typeof valor === 'number' || typeof valor === 'boolean') return String(valor);
  return null;
}

/** Objeto de parámetros de una llamada, aplanado a `Record<string, string>`. */
function params(valor: unknown): Record<string, string> {
  const salida: Record<string, string> = {};
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return salida;
  for (const [clave, dato] of Object.entries(valor as Record<string, unknown>)) {
    const plano = texto(dato);
    if (plano !== null) salida[clave] = plano;
    else if (dato !== null && dato !== undefined) salida[clave] = JSON.stringify(dato).slice(0, 200);
  }
  return salida;
}

function hit(platform: TrackingPlatform, accountId: string | null, event: string | null, parametros: Record<string, string>): TrackingHit {
  return {
    platform,
    label: ETIQUETAS[platform] ?? platform,
    category: CATEGORIAS[platform] ?? 'analytics',
    accountId,
    event,
    params: parametros,
    confidence: JS_HIT_CONFIDENCE,
    matched: ['js-hook'],
    // El cuerpo no se lee: los argumentos de la llamada son la evidencia.
    bodyReadable: true,
    request: { url: paginaActual, method: 'JS' },
    mechanism: 'js',
    problems: [],
  };
}

/**
 * Convierte las llamadas capturadas en hits normalizados, con las convenciones
 * de argumentos de cada SDK (los IDs que la llamada no repite se arrastran de la
 * llamada anterior del mismo global, igual que hace el SDK).
 */
export function analyzeJsCalls(calls: readonly QaJsCall[]): TrackingHit[] {
  const hits: TrackingHit[] = [];
  let pixelMeta: string | null = null;
  let pixelTikTok: string | null = null;
  let tagBing: string | null = null;
  let pixelX: string | null = null;
  let idGa4: string | null = null;
  let idLinkedIn: string | null = null;

  for (const call of calls) {
    const args = call.args ?? [];
    paginaActual = call.pageUrl ?? '';
    const comando = texto(args[0]);
    switch (call.target) {
      case 'fbq': {
        if (comando === 'init') {
          pixelMeta = texto(args[1]) ?? pixelMeta;
          hits.push(hit('meta', pixelMeta, null, params(args[2])));
          break;
        }
        if (comando === 'track' || comando === 'trackCustom') {
          hits.push(hit('meta', pixelMeta, texto(args[1]), params(args[2])));
          break;
        }
        if (comando === 'trackSingle' || comando === 'trackSingleCustom') {
          pixelMeta = texto(args[1]) ?? pixelMeta;
          hits.push(hit('meta', pixelMeta, texto(args[2]), params(args[3])));
        }
        break;
      }
      case 'ttq': {
        // Dos formas reales del pixel: el stub es una **función** que recibe el
        // comando primero (`ttq('track', nombre, props)` → comando en `args[0]`,
        // nombre en `args[1]`), o un **objeto** con métodos (`ttq.track(nombre,
        // props)` → nombre en `args[0]`). Antes se leía siempre `args[0]`, así que
        // la llamada de la función se registraba con el nombre del comando
        // ("track") y el pixel id quedaba como "load": la conversión de TikTok
        // nunca aparecía (bug real, encontrado el 2026-09-19).
        const porFuncion = comando === 'track' || comando === 'page' || comando === 'load' || comando === 'identify';
        const metodo = porFuncion ? comando : call.method;
        const base = porFuncion ? 1 : 0;
        if (metodo === 'load') {
          pixelTikTok = texto(args[base]) ?? pixelTikTok;
          hits.push(hit('tiktok', pixelTikTok, null, {}));
          break;
        }
        if (metodo === 'page') {
          hits.push(hit('tiktok', pixelTikTok, 'Pageview', {}));
          break;
        }
        if (metodo === 'identify') break;
        const nombre = texto(args[base]);
        if (!nombre) break;
        // El pixel renombra `Purchase` a `CompletePayment` (mismo criterio que
        // `tracking/providers/tiktok.ts`).
        hits.push(hit('tiktok', pixelTikTok, nombre === 'Purchase' ? 'CompletePayment' : nombre, params(args[base + 1])));
        break;
      }
      case 'uetq': {
        const buscar = (item: unknown, sufijo: string) => {
          if (Array.isArray(item)) return buscar(item[0], sufijo);
          if (item && typeof item === 'object') {
            const objeto = item as Record<string, unknown>;
            const nombre = texto(objeto.event ?? objeto.q ?? objeto.name);
            tagBing = texto(objeto.ti) ?? tagBing;
            // `evt: 'pageHide'` (y el `event` homónimo) es el beacon de descarga
            // del navegador, no un evento del tag.
            if (nombre === 'pageHide' || objeto.evt === 'pageHide') return null;
            return hit('bing_uet', tagBing, nombre, params(objeto));
          }
          return null;
        };
        const items = args.length > 1 ? [args] : args;
        for (const item of items) {
          const primero = Array.isArray(item) ? texto(item[0]) : null;
          if (primero === 'config') {
            tagBing = texto((item as unknown[])[1]) ?? tagBing;
            hits.push(hit('bing_uet', tagBing, null, {}));
            continue;
          }
          if (primero === 'set') {
            const objeto = (item as unknown[])[1];
            tagBing = texto(objeto && typeof objeto === 'object' ? (objeto as Record<string, unknown>).ti : null) ?? tagBing;
            continue;
          }
          if (primero === 'event') {
            const objeto = (item as unknown[])[2];
            if (objeto && typeof objeto === 'object') {
              tagBing = texto((objeto as Record<string, unknown>).ti) ?? tagBing;
            }
            hits.push(hit('bing_uet', tagBing, texto((item as unknown[])[1]), params(objeto)));
            continue;
          }
          const detectado = buscar(item, '');
          if (detectado) hits.push(detectado);
        }
        break;
      }
      case 'lintrk': {
        const parametros = params(args[1]);
        idLinkedIn = parametros.pid ?? idLinkedIn;
        hits.push(hit('linkedin', idLinkedIn, comando ?? 'track', parametros));
        break;
      }
      case 'twq': {
        if (comando === 'init') {
          pixelX = texto(args[1]) ?? pixelX;
          hits.push(hit('x_ads', pixelX, null, {}));
          break;
        }
        hits.push(hit('x_ads', pixelX, texto(args[1]), params(args[2])));
        break;
      }
      case 'clarity': {
        if (comando === 'event') {
          hits.push(hit('clarity', null, texto(args[1]), params(args[2])));
          break;
        }
        hits.push(hit('clarity', null, comando, params(args[1])));
        break;
      }
      case 'gtag': {
        const id = texto(args[1]);
        const esAds = typeof id === 'string' && /^AW-\d+/.test(id);
        if (comando === 'config') {
          if (esAds) hits.push(hit('google_ads', id, null, params(args[2])));
          else {
            idGa4 = id ?? idGa4;
            hits.push(hit('ga4', idGa4, null, params(args[2])));
          }
          break;
        }
        if (comando === 'event') {
          const parametros = params(args[2]);
          const destino = parametros.send_to ?? id ?? '';
          if (/^AW-\d+/.test(destino)) hits.push(hit('google_ads', destino, texto(args[1]), parametros));
          else hits.push(hit('ga4', idGa4 ?? destino, texto(args[1]), parametros));
        }
        break;
      }
      default:
        break;
    }
  }
  return hits;
}
