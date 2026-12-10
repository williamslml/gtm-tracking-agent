import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalScheduler, type SchedulerOptions } from '../src/jobs/local-scheduler.js';

let directory: string;
let stateFile: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-jobs-'));
  stateFile = path.join(directory, 'queue.json');
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const scheduler = (overrides: Partial<SchedulerOptions<string>> = {}) =>
  createLocalScheduler<string>({
    stateFile,
    maxAttempts: 3,
    runQa: async () => {},
    runHourly: async () => {},
    runDaily: async () => {},
    ...overrides,
  });

const queued = async () => (JSON.parse(await readFile(stateFile, 'utf8')) as { queue: Array<{ data: string; attempts: number }> }).queue;

describe('cola local de escritorio', () => {
  it('ejecuta lo encolado y lo quita al terminar', async () => {
    const runQa = vi.fn(async () => {});
    const jobs = scheduler({ runQa });
    await jobs.enqueue('a');
    await jobs.drain();
    expect(runQa).toHaveBeenCalledWith('a', 0);
    expect(await queued()).toEqual([]);
  });

  it('reintenta con el número de intento y se rinde al agotarlos', async () => {
    const runQa = vi.fn(async () => {
      throw new Error('reintentar');
    });
    const jobs = scheduler({ runQa });
    await jobs.enqueue('a');
    await jobs.drain();
    expect(runQa.mock.calls.map((call) => (call as unknown[])[1])).toEqual([0, 1, 2]);
    expect(await queued()).toEqual([]);
  });

  it('retoma lo pendiente al volver a abrir sin reiniciar la cuenta de intentos', async () => {
    // El primer proceso «se cierra» a mitad del trabajo: la promesa no termina nunca.
    const closed = scheduler({ runQa: () => new Promise(() => {}) });
    await closed.enqueue('a');
    await vi.waitFor(async () => expect((await queued())[0]).toMatchObject({ attempts: 1 }));

    const runQa = vi.fn(async () => {});
    await scheduler({ runQa }).drain();
    expect(runQa).toHaveBeenCalledWith('a', 1);
    expect(await queued()).toEqual([]);
  });

  it('un trabajo que falla no frena a los demás', async () => {
    const done: string[] = [];
    const jobs = scheduler({
      runQa: async (data) => {
        if (data === 'falla') throw new Error('reintentar');
        done.push(data);
      },
    });
    await jobs.enqueue('falla');
    await jobs.enqueue('bien');
    await jobs.drain();
    expect(done).toEqual(['bien']);
  });

  it('corre la limpieza diaria una vez al día y GA4 en cada ciclo', async () => {
    let time = 1_000_000;
    const runHourly = vi.fn(async () => {});
    const runDaily = vi.fn(async () => {});
    const jobs = scheduler({ runHourly, runDaily, now: () => time });
    await jobs.tick();
    time += 60 * 60 * 1000;
    await jobs.tick();
    time += 24 * 60 * 60 * 1000;
    await jobs.tick();
    expect(runHourly).toHaveBeenCalledTimes(3);
    expect(runDaily).toHaveBeenCalledTimes(2);
  });

  it('un fallo programado no detiene los ciclos siguientes', async () => {
    const runHourly = vi.fn().mockRejectedValueOnce(new Error('sin red')).mockResolvedValue(undefined);
    const jobs = scheduler({ runHourly });
    await jobs.tick();
    await jobs.tick();
    expect(runHourly).toHaveBeenCalledTimes(2);
  });
});

describe('validación en vivo del Catálogo en el programador local', () => {
  it('corre al abrir y luego cada intervalo, sin superponer vueltas, y se detiene con stop()', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let finish!: () => void;
      const runValidations = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
      const jobs = scheduler({ runValidations, validationIntervalMs: 1000 });
      jobs.start();
      expect(runValidations).toHaveBeenCalledTimes(1);
      // La vuelta anterior sigue encolando: la siguiente no se superpone.
      await vi.advanceTimersByTimeAsync(1000);
      expect(runValidations).toHaveBeenCalledTimes(1);
      finish();
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        expect(runValidations).toHaveBeenCalledTimes(2);
      });
      finish();
      jobs.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(runValidations).toHaveBeenCalledTimes(2);
      // start() también lanza la cola y la tarea diaria, que escriben el estado:
      // se esperan antes de borrar la carpeta temporal.
      await jobs.tick();
      await jobs.drain();
    } finally {
      vi.useRealTimers();
    }
  });

  it('un fallo de la vuelta de validación no tira el programador', async () => {
    const runValidations = vi.fn(async () => {
      throw new Error('sin base');
    });
    const jobs = scheduler({ runValidations });
    await expect(jobs.validate()).resolves.toBeUndefined();
    await expect(jobs.validate()).resolves.toBeUndefined();
    expect(runValidations).toHaveBeenCalledTimes(2);
  });
});
