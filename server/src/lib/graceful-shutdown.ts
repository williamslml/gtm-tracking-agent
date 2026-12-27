/**
 * Apagado ordenado del proceso.
 *
 * Los procesos de Chromium de las sesiones de QA (`browser/runner.ts`) quedan a propósito un rato en memoria
 * (SESSION_TTL_MS) para que `browser_get_datalayer` y `browser_screenshot` puedan inspeccionarlos. Si el
 * proceso muere antes de que el timer los limpie (Ctrl+C, SIGTERM), quedarían huérfanos.
 */
import { closeAllQaSessions } from '../browser/runner.js';
import { connections } from '../stape/connection.js';
import { childLogger } from './logger.js';

const log = childLogger('lib.graceful-shutdown');

let installed = false;

/** Cierra los navegadores y las conexiones abiertas. Idempotente. */
export async function closeProcessResources(): Promise<void> {
  await Promise.all([closeAllQaSessions(), connections.closeAll()]);
}

export function registerProcessShutdown(): void {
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
