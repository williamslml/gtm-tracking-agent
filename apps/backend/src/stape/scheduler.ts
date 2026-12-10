/**
 * Concurrencia acotada y adaptativa de las llamadas a Stape (docs/ARCHITECTURE.md
 * 2.3, «Velocidad de las lecturas»). Cada lectura tarda cerca de 2,7 s, así que
 * leer en serie una versión o un workspace completo tarda un minuto. El
 * planificador deja pasar hasta `max` llamadas a la vez (4 por defecto).
 *
 * Una respuesta de cuota (429) baja el límite a 1: así no se empeora la cuota que
 * ya se agotó. Pasado `recoverAfterMs` sin nuevos errores de cuota, el límite sube
 * de uno en uno hasta volver a `max`.
 */
export interface Scheduler {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Avisa de una respuesta de cuota: baja la concurrencia a 1. */
  reportQuota(): void;
  /** Límite de concurrencia vigente (para pruebas y registros). */
  readonly limit: number;
}

export interface SchedulerOptions {
  max?: number;
  recoverAfterMs?: number;
  now?: () => number;
}

export const DEFAULT_CONCURRENCY = 4;
const HARD_MAX = 8;

/** `GTM_AGENT_STAPE_CONCURRENCY`: entero entre 1 y 8; cualquier otro valor usa el predeterminado. */
export function concurrencyFromEnv(raw = process.env.GTM_AGENT_STAPE_CONCURRENCY): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= HARD_MAX ? value : DEFAULT_CONCURRENCY;
}

export function createScheduler(options: SchedulerOptions = {}): Scheduler {
  const max = Math.min(Math.max(1, Math.floor(options.max ?? concurrencyFromEnv())), HARD_MAX);
  const recoverAfterMs = options.recoverAfterMs ?? 30_000;
  const now = options.now ?? Date.now;

  let limit = max;
  let active = 0;
  let lastChange = 0;
  const waiting: Array<() => void> = [];

  function recover(): void {
    if (limit < max && now() - lastChange >= recoverAfterMs) {
      limit += 1;
      lastChange = now();
    }
  }

  function release(): void {
    active -= 1;
    recover();
    while (active < limit && waiting.length > 0) waiting.shift()!();
  }

  async function acquire(): Promise<void> {
    recover();
    if (active < limit) {
      active += 1;
      return;
    }
    // El lugar se reserva al despertar, no al salir de la cola: así `active` nunca pasa del límite.
    await new Promise<void>((resolve) =>
      waiting.push(() => {
        active += 1;
        resolve();
      })
    );
  }

  return {
    async run(task) {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
    reportQuota() {
      limit = 1;
      lastChange = now();
    },
    get limit() {
      return limit;
    },
  };
}
