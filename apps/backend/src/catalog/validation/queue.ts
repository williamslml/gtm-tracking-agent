/**
 * Cola de validaciones en vivo. Corre de a una (un navegador a la vez, con el
 * candado compartido con el QA, `browser/browser-lock.ts`) y deja una pausa
 * corta entre páginas para no cargar el sitio del cliente ni el equipo.
 *
 * Vive en memoria a propósito: la validación programada vuelve a calcular qué
 * está vencido desde la base en cada vuelta, así que un cierre de la app no
 * pierde nada que importe (como mucho, una validación manual que se pide de
 * nuevo con un clic).
 */
import { withBrowserLock } from '../../browser/browser-lock.js';
import { childLogger } from '../../lib/logger.js';

const log = childLogger('catalog.validation.queue');

export interface QueueJob {
  catalogEventId: string;
}

export interface ValidationQueueOptions<T extends QueueJob> {
  run: (job: T) => Promise<void>;
  /** Pausa entre una página y la siguiente (se lee en cada pausa). */
  delayMs: number | (() => number);
  sleep?: (ms: number) => Promise<void>;
  /** Por defecto, el candado compartido del navegador. Los tests pasan uno propio. */
  lock?: <R>(job: () => Promise<R>) => Promise<R>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

export function createValidationQueue<T extends QueueJob>(options: ValidationQueueOptions<T>) {
  const sleep = options.sleep ?? defaultSleep;
  const lock = options.lock ?? (<R>(job: () => Promise<R>) => withBrowserLock('validation', job));
  const pending: T[] = [];
  let running: T | null = null;
  let draining: Promise<void> | null = null;

  function isQueued(catalogEventId: string): boolean {
    return running?.catalogEventId === catalogEventId || pending.some((job) => job.catalogEventId === catalogEventId);
  }

  async function drain(): Promise<void> {
    let first = true;
    for (;;) {
      const job = pending.shift();
      if (!job) return;
      // Cuenta como en curso también durante la pausa: no se puede volver a encolar.
      running = job;
      const delayMs = typeof options.delayMs === 'function' ? options.delayMs() : options.delayMs;
      if (!first && delayMs > 0) await sleep(delayMs);
      first = false;
      try {
        await lock(() => options.run(job));
      } catch (error) {
        log.error({ err: error, catalogEventId: job.catalogEventId }, 'falló una validación en vivo');
      } finally {
        running = null;
      }
    }
  }

  /** Agrega los trabajos que no estén ya en la cola. Devuelve los que entraron. */
  function enqueue(jobs: readonly T[]): T[] {
    const added: T[] = [];
    for (const job of jobs) {
      if (isQueued(job.catalogEventId) || added.some((other) => other.catalogEventId === job.catalogEventId)) continue;
      added.push(job);
    }
    pending.push(...added);
    if (added.length > 0) kick();
    return added;
  }

  function kick(): void {
    if (draining) return;
    draining = drain().finally(() => {
      draining = null;
      // Algo entró justo cuando la vuelta anterior terminaba.
      if (pending.length > 0) kick();
    });
  }

  return {
    enqueue,
    isQueued,
    queuedIds: () => [...(running ? [running.catalogEventId] : []), ...pending.map((job) => job.catalogEventId)],
    /** Espera a que se vacíe la cola (tests y apagado). */
    idle: async () => {
      while (draining) await draining;
    },
  };
}
