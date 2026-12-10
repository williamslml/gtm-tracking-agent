/**
 * Registro de las sesiones de navegador abiertas y su limpieza por tiempo.
 */
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { NetworkCall } from './types.js';
import { AppError } from '../lib/errors.js';

export type BrowserLauncher = () => Promise<Browser>;

/**
 * UA de Chrome real. **No es cosmético**: con el UA por defecto de Playwright
 * (`HeadlessChrome/…`) varios vendors **suprimen el hit**. Verificado contra el
 * sitio real de referencia (2026-09-19): con UA headless el pixel de Meta carga,
 * crea `_fbp` y **no manda ningún `facebook.com/tr`**; con UA de Chrome salen los
 * 6 hits de la misma página (mismo Chrome, headless, misma IP).
 */
export const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

export const defaultLauncher: BrowserLauncher = () =>
  chromium.launch({
    headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
    // WebRTC no pasa por el proxy de salida (ver navigation-guard.ts): se le
    // prohíbe abrir UDP por fuera de él.
    args: [`--user-agent=${CHROME_USER_AGENT}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  });

interface QaSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  networkCalls: NetworkCall[];
  lastUsedAt: number;
  /** Verdadero mientras una corrida la está usando: no se evicta. */
  inUse?: boolean;
  // Foto (base64) tomada por findElement() cuando resuelve un exactMatch —
  // ver ARCHITECTURE.md junto a "Selección visual asistida". No es del QA
  // suite: vive en la misma sesión solo porque el Map ya existe y el
  // sessionId ya vuelve al modelo desde browser_find_element.
  discoveryScreenshot?: string;
}

export const sessions = new Map<string, QaSession>();

/**
 * Browsers lanzados que todavía no quedaron asociados a una sesión. Si algo
 * falla en el tramo `launch()` → `sessions.set(...)` (contexto, página, rutas),
 * ese proceso quedaba huérfano y fuera del Map que lo evicta (auditoría
 * 2026-09-19). Se cierran en la evicción pasados el mismo TTL.
 */
export const pendingBrowsers = new Map<Browser, number>();

const SESSION_TTL_MS = 10 * 60 * 1000;

// Antes, evictStaleSessions() solo corría al INICIO de la siguiente llamada
// a runQaSuite/runPairedQaSuite (fuga real encontrada en auditoría): con uso
// esporádico de QA (no continuo), los procesos de Chromium de la última
// tanda quedaban vivos en memoria indefinidamente hasta que alguien volviera
// a correr QA. Este intervalo los limpia de forma activa, sin depender de
// que llegue una corrida nueva.
const EVICTION_INTERVAL_MS = 5 * 60 * 1000;

export let evictionTimer: NodeJS.Timeout | null = null;

export function evictStaleSessions(): void {
  const now = Date.now();
  for (const [browser, lanzadoEn] of pendingBrowsers) {
    if (now - lanzadoEn > SESSION_TTL_MS) {
      void browser.close().catch(() => {});
      pendingBrowsers.delete(browser);
    }
  }
  for (const [id, session] of sessions) {
    // Una sesión EN USO no se evicta (antes podía cerrarse el browser a mitad de
    // una corrida larga, auditoría 2026-09-19)… pero con un tope: si quedó marcada
    // como en uso y nadie la liberó (corrida que murió sin pasar por `finalize`),
    // se evicta igual pasado el doble del TTL para no filtrar el proceso.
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
 * Cierra TODAS las sesiones vivas y apaga el timer de evicción. Lo usa el
 * cierre ordenado del proceso (`src/lib/graceful-shutdown.ts`): sin esto, un
 * SIGINT/SIGTERM del backend dejaba los procesos de Chromium de la última
 * tanda corriendo hasta que el sistema operativo los reapeara (hallazgo de
 * auditoría 2026-09-18). No lo llaman los tests: ahí las sesiones se simulan
 * con un launcher falso.
 */
export async function closeAllQaSessions(): Promise<void> {
  if (evictionTimer) {
    clearInterval(evictionTimer);
    evictionTimer = null;
  }
  const pending = [...sessions.values()];
  sessions.clear();
  await Promise.all(pending.map((session) => session.browser.close().catch(() => {})));
}

/** Cierra una sesión puntual ya terminada (validación en vivo). Nunca lanza. */
export async function closeQaSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  await session.browser.close().catch(() => {});
}

/** Una sesión terminada puede evictarse por tiempo; mientras está en uso, no. */
export function releaseSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.inUse = false;
  session.lastUsedAt = Date.now();
}

export function getSession(sessionId: string): QaSession {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new AppError('VALIDATION_ERROR', `sessionId de QA desconocida o expirada: "${sessionId}"`);
  }
  session.lastUsedAt = Date.now();
  return session;
}

/**
 * Sólo para tests: fuerza a que la próxima consulta no encuentre sesiones, y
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
