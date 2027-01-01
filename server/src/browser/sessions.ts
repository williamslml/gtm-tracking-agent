/**
 * Registro de las sesiones de navegador abiertas y su limpieza por tiempo.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { NetworkCall } from './types.js';
import type { PreviewIsolation } from './preview-isolation.js';
import { AppError } from '../lib/errors.js';

export type BrowserLauncher = () => Promise<Browser>;

/**
 * UA de Chrome real. **No es cosmético**: con el UA por defecto de Playwright (`HeadlessChrome/…`) varias
 * plataformas **suprimen el hit**. El píxel de Meta, por ejemplo, carga y crea `_fbp`, pero no manda
 * ningún `facebook.com/tr`.
 */
export const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

/** Edge viene con Windows; Chrome y el navegador de Playwright son alternativas. Nunca se descarga ninguno. */
const CHANNELS = ['msedge', 'chrome', undefined] as const;
const isMissing = (error: unknown) =>
  /is not found at|Executable doesn't exist|not installed/i.test(String((error as Error)?.message));

export const defaultLauncher: BrowserLauncher = async () => {
  // Se carga al usarlo: es la mayor parte del paquete y retrasaría el inicio.
  const { chromium } = await import('playwright');
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch({
        channel,
        headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
        args: [
          `--user-agent=${CHROME_USER_AGENT}`,
          // WebRTC envía por UDP sin pasar por el proxy que frena lo interno. El nombre cambió entre versiones.
          '--webrtc-ip-handling-policy=disable_non_proxied_udp',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  throw new AppError(
    'CONFIG_ERROR',
    'No se encontró Microsoft Edge ni Google Chrome en este equipo. Instala uno de los dos y vuelve a intentarlo.'
  );
};

const BROWSER_EXIT_WAIT_MS = 2_000;

/**
 * Cierra las páginas y espera poco a que termine el proceso: Edge y Chrome pueden
 * tardar más de un minuto en salir. Si siguen abiertos, Playwright los termina al
 * apagarse el servidor.
 */
export async function closeBrowser(browser: Browser): Promise<void> {
  await Promise.all((browser.contexts?.() ?? []).map((context) => context.close().catch(() => {})));
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, BROWSER_EXIT_WAIT_MS);
  });
  await Promise.race([browser.close().catch(() => {}), limit]);
  clearTimeout(timer);
}

interface QaSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  networkCalls: NetworkCall[];
  lastUsedAt: number;
  /** Verdadero mientras una corrida la está usando: no se evicta. */
  inUse?: boolean;
  // Foto (base64) que toma findElement() cuando resuelve un exactMatch.
  discoveryScreenshot?: string;
  /** La prueba previa registra con nombres propios: lo que se lea después se entrega sin ellos. */
  isolation?: PreviewIsolation;
}

export const sessions = new Map<string, QaSession>();

/**
 * Navegadores lanzados que todavía no quedaron asociados a una sesión. Si algo falla entre `launch()` y
 * `sessions.set(...)` (contexto, página, rutas), el proceso quedaría huérfano y fuera del Map que lo
 * cierra. Se cierran en la evicción, pasado el mismo TTL.
 */
export const pendingBrowsers = new Map<Browser, number>();

/** La cancelación del trabajo en curso: la ven todos los caminos sin pasarla de función en función. */
const jobSignal = new AsyncLocalStorage<AbortSignal | undefined>();

export const withJobSignal = <T>(signal: AbortSignal | undefined, job: () => Promise<T>): Promise<T> =>
  jobSignal.run(signal, job);

export function throwIfJobCancelled(): void {
  jobSignal.getStore()?.throwIfAborted();
}

/** Único modo de abrir un navegador: no abre nada tras una cancelación y cierra el que estaba abriendo. */
export async function openBrowser(launch: BrowserLauncher): Promise<Browser> {
  throwIfJobCancelled();
  const browser = await launch();
  if (jobSignal.getStore()?.aborted) await closeBrowser(browser);
  throwIfJobCancelled();
  pendingBrowsers.set(browser, Date.now());
  return browser;
}

const SESSION_TTL_MS = 10 * 60 * 1000;

// Limpia los procesos de Chromium de la última corrida sin depender de que llegue otra.
const EVICTION_INTERVAL_MS = 5 * 60 * 1000;

let evictionTimer: NodeJS.Timeout | null = null;

export function evictStaleSessions(): void {
  const now = Date.now();
  for (const [browser, lanzadoEn] of pendingBrowsers) {
    if (now - lanzadoEn > SESSION_TTL_MS) {
      void browser.close().catch(() => {});
      pendingBrowsers.delete(browser);
    }
  }
  for (const [id, session] of sessions) {
    // Una sesión EN USO no se cierra, para no cortar una corrida larga, pero con un tope: si quedó marcada
    // como en uso y nadie la liberó (corrida que murió sin pasar por `finalize`), se cierra pasado el doble
    // del TTL.
    const vencida = now - session.lastUsedAt > SESSION_TTL_MS;
    if (vencida && (!session.inUse || now - session.lastUsedAt > SESSION_TTL_MS * 2)) {
      void session.browser.close().catch(() => {});
      sessions.delete(id);
    }
  }
}

/** `unref()`: nunca debe mantener vivo el proceso solo por este timer (ej. un script de un solo uso que corre QA y termina). */
export function ensureEvictionTimerStarted(): void {
  if (evictionTimer) return;
  evictionTimer = setInterval(evictStaleSessions, EVICTION_INTERVAL_MS);
  evictionTimer.unref();
}

/**
 * Cierra TODAS las sesiones vivas y apaga el timer de evicción. Lo usa el cierre ordenado del proceso
 * (`src/lib/graceful-shutdown.ts`): sin esto, un SIGINT o SIGTERM dejaría procesos de Chromium
 * huérfanos.
 */
export async function closeAllQaSessions(): Promise<void> {
  if (evictionTimer) {
    clearInterval(evictionTimer);
    evictionTimer = null;
  }
  const open = [...[...sessions.values()].map((session) => session.browser), ...pendingBrowsers.keys()];
  sessions.clear();
  pendingBrowsers.clear();
  await Promise.all(open.map(closeBrowser));
}

/** Cierra una sesión puntual ya terminada (validación en vivo). Nunca lanza. */
export async function closeQaSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  await closeBrowser(session.browser);
}

/** Cada sesión terminada mantiene un navegador abierto para poder consultarla: solo se guardan las últimas. */
export const MAX_IDLE_SESSIONS = 8;

/** Una sesión terminada puede evictarse por tiempo; mientras está en uso, no. */
export function releaseSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.inUse = false;
  session.lastUsedAt = Date.now();
  const idle = [...sessions].filter(([, { inUse }]) => !inUse).sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt);
  for (const [id] of idle.slice(0, -MAX_IDLE_SESSIONS)) if (id !== sessionId) void closeQaSession(id);
}

export function getSession(sessionId: string): QaSession {
  const session = sessions.get(sessionId);
  // La página que dejó de responder se cerró, aunque su prueba siga anotada.
  if (!session || session.page.isClosed?.()) {
    throw new AppError('VALIDATION_ERROR', 'Esa prueba ya se cerró. Vuelve a correrla para ver su detalle.');
  }
  session.lastUsedAt = Date.now();
  return session;
}

/**
 * Solo para tests: fuerza a que la próxima consulta no encuentre sesiones, y
 * resetea el timer de limpieza activa — sin esto, un timer real arrancado en
 * un test anterior sigue vivo cuando otro test instala fake timers, y nunca
 * se dispara dentro de ese test (el intervalo real quedó fuera del reloj
 * simulado).
 */
export function resetSessionsForTests(): void {
  sessions.clear();
  if (evictionTimer) {
    clearInterval(evictionTimer);
    evictionTimer = null;
  }
}
