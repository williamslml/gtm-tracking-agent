/**
 * Programador local de escritorio (sustituye a Inngest cuando la app corre en el
 * equipo de la persona). La cola de QA se guarda en disco y se retoma al volver a
 * abrir; GA4 se recolecta mientras la app está abierta.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { childLogger } from '../lib/logger.js';

const log = childLogger('jobs.local');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const VALIDATION_INTERVAL_MS = 15 * 60 * 1000;

interface QueuedJob<T> {
  id: string;
  data: T;
  /** Intentos ya iniciados. Se guarda antes de ejecutar para que un cierre brusco no repita sin límite. */
  attempts: number;
}

interface State<T> {
  queue: Array<QueuedJob<T>>;
  lastDailyAt?: number;
}

export interface SchedulerOptions<T> {
  stateFile: string;
  maxAttempts: number;
  /** `attempt` empieza en 0. Si lanza un error, se vuelve a intentar. */
  runQa: (data: T, attempt: number) => Promise<unknown>;
  runHourly: () => Promise<unknown>;
  runDaily: () => Promise<unknown>;
  /**
   * Validación en vivo del Catálogo. Corre al abrir y luego cada
   * `validationIntervalMs` (por defecto 15 minutos): solo encola lo vencido,
   * así que una app cerrada varios días valida cada evento una sola vez.
   */
  runValidations?: () => Promise<unknown>;
  validationIntervalMs?: number;
  now?: () => number;
  /** Pausa tras un intento fallido, para no agotar los reintentos en segundos. */
  retryDelayMs?: number;
}

export function createLocalScheduler<T>(options: SchedulerOptions<T>) {
  const now = options.now ?? Date.now;
  let writing: Promise<unknown> = Promise.resolve();
  let draining: Promise<void> | null = null;
  let ticking: Promise<void> | null = null;
  let validating: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let validationTimer: NodeJS.Timeout | null = null;

  async function read(): Promise<State<T>> {
    let content: string;
    try {
      content = await readFile(options.stateFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { queue: [] };
      // Sin poder leerla no se sigue: escribir encima borraría lo pendiente.
      throw error;
    }
    try {
      const state = JSON.parse(content) as State<T>;
      if (Array.isArray(state.queue)) return state;
    } catch {
      // Se aparta abajo.
    }
    // Un archivo dañado se conserva aparte antes de empezar una cola nueva.
    log.error('la cola local está dañada, se guarda una copia y se empieza de nuevo');
    await rename(options.stateFile, `${options.stateFile}.corrupt`).catch(() => undefined);
    return { queue: [] };
  }

  /** Las modificaciones se aplican de una en una y se guardan de forma atómica. */
  function update(change: (state: State<T>) => void): Promise<State<T>> {
    const apply = async () => {
      const state = await read();
      change(state);
      await mkdir(path.dirname(options.stateFile), { recursive: true });
      const temporary = `${options.stateFile}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, options.stateFile);
      return state;
    };
    const next = writing.then(apply, apply);
    writing = next;
    return next;
  }

  async function runQueue(): Promise<void> {
    for (;;) {
      const [job] = (await read()).queue;
      if (!job) return;
      if (job.attempts >= options.maxAttempts) {
        log.error({ jobId: job.id }, 'el QA agotó sus intentos');
        await update((state) => {
          state.queue = state.queue.filter((item) => item.id !== job.id);
        });
        continue;
      }
      await update((state) => {
        const stored = state.queue.find((item) => item.id === job.id);
        if (stored) stored.attempts += 1;
      });
      try {
        await options.runQa(job.data, job.attempts);
        await update((state) => {
          state.queue = state.queue.filter((item) => item.id !== job.id);
        });
      } catch (error) {
        log.warn({ jobId: job.id, err: error }, 'el QA pidió otro intento');
        // Pasa al final para no frenar al resto de la cola.
        await update((state) => {
          const stored = state.queue.find((item) => item.id === job.id);
          if (stored) state.queue = [...state.queue.filter((item) => item.id !== job.id), stored];
        });
        if (options.retryDelayMs) await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs).unref());
      }
    }
  }

  /** Un solo QA a la vez: usa el navegador. */
  function drain(): Promise<void> {
    draining ??= runQueue()
      .catch((error) => log.error({ err: error }, 'falló la cola de QA'))
      .finally(() => {
        draining = null;
      });
    return draining;
  }

  function tick(): Promise<void> {
    ticking ??= (async () => {
      const { lastDailyAt } = await read();
      if (!lastDailyAt || now() - lastDailyAt >= DAY_MS) {
        // Si la tarea diaria falla se reintenta en la próxima hora, sin frenar la de cada hora.
        try {
          await options.runDaily();
          await update((state) => {
            state.lastDailyAt = now();
          });
        } catch (error) {
          log.error({ err: error }, 'falló la tarea diaria');
        }
      }
      await options.runHourly();
    })()
      .catch((error) => log.error({ err: error }, 'falló una tarea programada'))
      .finally(() => {
        ticking = null;
      });
    return ticking;
  }

  /** Una sola vuelta de validación a la vez; la siguiente espera a que termine de encolar. */
  function validate(): Promise<void> {
    if (!options.runValidations) return Promise.resolve();
    const run = options.runValidations;
    validating ??= run()
      .then(() => undefined)
      .catch((error) => log.error({ err: error }, 'falló la vuelta de validación del Catálogo'))
      .finally(() => {
        validating = null;
      });
    return validating;
  }

  async function enqueue(data: T): Promise<void> {
    await update((state) => {
      state.queue.push({ id: randomUUID(), data, attempts: 0 });
    });
    void drain();
  }

  function start(): void {
    if (timer) return;
    void drain();
    void tick();
    timer = setInterval(() => void tick(), HOUR_MS);
    timer.unref();
    if (options.runValidations) {
      void validate();
      validationTimer = setInterval(() => void validate(), options.validationIntervalMs ?? VALIDATION_INTERVAL_MS);
      validationTimer.unref();
    }
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    if (validationTimer) clearInterval(validationTimer);
    timer = null;
    validationTimer = null;
  }

  return { enqueue, start, stop, drain, tick, validate };
}
