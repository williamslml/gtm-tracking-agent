/**
 * Apagado ordenado del proceso (backend Fastify y servidor MCP, que son los
 * dos procesos largos del sistema).
 *
 * Qué queda vivo fuera del ciclo de request y por lo tanto no se libera solo:
 *
 * 1. **Procesos de Chromium** de las sesiones de QA (`browser/runner.ts`) —
 *    quedan a propósito un rato en memoria (SESSION_TTL_MS) para que
 *    `browser_get_datalayer`/`browser_screenshot` puedan inspeccionarlos
 *    después. El timer de evicción los limpia a los 10 minutos, pero si el
 *    proceso muere antes (Ctrl+C, deploy, SIGTERM) quedaban huérfanos hasta
 *    que el sistema operativo los reapeara (hallazgo de auditoría 2026-09-18).
 * 2. **El handle de SQLite** (`db/client.ts`) — con WAL activo, morir sin
 *    cerrar deja los `-wal`/`-shm` sin checkpoint.
 *
 * Solo se registra desde los puntos de entrada reales (`startServer`,
 * `startGtmMcpServer`), nunca desde `buildServer()`: los tests construyen
 * servidores múltiples sobre la MISMA base y un hook de cierre que apague la
 * DB entre tests rompería todo.
 */
import { closeAllQaSessions } from '../browser/runner.js';
import { closeDb } from '../db/client.js';
import { childLogger } from './logger.js';

const log = childLogger('lib.graceful-shutdown');

let installed = false;

/** Libera lo que sobrevive al ciclo de request. Idempotente. */
export async function closeProcessResources(): Promise<void> {
  await closeAllQaSessions();
  closeDb();
}

export interface ClosableApp {
  /** `app.close()` de Fastify: deja de aceptar requests y espera los en curso. */
  close: () => Promise<void>;
}

/**
 * `app` es opcional a propósito: el servidor MCP no tiene Fastify (habla
 * stdio), pero sí deja Chromium y SQLite abiertos.
 */
export function registerProcessShutdown(app?: ClosableApp): void {
  if (installed) return;
  installed = true;

  let closing = false;

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      // Segundo Ctrl+C durante el cierre: se corta sin esperar, para no
      // dejar el proceso colgado si un cierre se traba.
      if (closing) {
        log.warn({ signal }, 'segundo cierre — saliendo sin esperar');
        process.exit(0);
      }
      closing = true;
      log.info({ signal }, 'apagado ordenado');
      void (async () => {
        try {
          await app?.close();
          await closeProcessResources();
        } catch (error) {
          log.error({ err: error }, 'error en el apagado ordenado');
        } finally {
          process.exit(0);
        }
      })();
    });
  }
}
