/**
 * Concurrencia de la validación en vivo: un navegador a la vez, pausa entre
 * páginas, sin duplicados, y el QA de Pendientes con prioridad
 * (catalog/validation/queue.ts y browser/browser-lock.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createValidationQueue } from '../src/catalog/validation/queue.js';
import { resetBrowserLockForTests, withBrowserLock } from '../src/browser/browser-lock.js';

afterEach(() => resetBrowserLockForTests());

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('createValidationQueue', () => {
  it('corre de a una validación, con la pausa entre páginas', async () => {
    let active = 0;
    let maxActive = 0;
    const events: string[] = [];
    const queue = createValidationQueue({
      delayMs: 50,
      sleep: async (ms) => {
        events.push(`pausa:${ms}`);
      },
      run: async (job) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        events.push(`inicio:${job.catalogEventId}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      },
    });
    queue.enqueue([{ catalogEventId: 'a' }, { catalogEventId: 'b' }, { catalogEventId: 'c' }]);
    await queue.idle();
    expect(maxActive).toBe(1);
    expect(events).toEqual(['inicio:a', 'pausa:50', 'inicio:b', 'pausa:50', 'inicio:c']);
  });

  it('no encola dos veces el mismo evento, ni mientras corre', async () => {
    const gate = deferred();
    const runs: string[] = [];
    const queue = createValidationQueue({
      delayMs: 0,
      run: async (job) => {
        runs.push(job.catalogEventId);
        if (job.catalogEventId === 'a') await gate.promise;
      },
    });
    expect(queue.enqueue([{ catalogEventId: 'a' }, { catalogEventId: 'a' }, { catalogEventId: 'b' }])).toHaveLength(2);
    expect(queue.enqueue([{ catalogEventId: 'a' }, { catalogEventId: 'b' }])).toHaveLength(0);
    expect(queue.isQueued('a')).toBe(true);
    gate.resolve();
    await queue.idle();
    expect(runs).toEqual(['a', 'b']);
    expect(queue.isQueued('a')).toBe(false);
  });

  it('un fallo de una validación no frena a las siguientes', async () => {
    const runs: string[] = [];
    const queue = createValidationQueue({
      delayMs: 0,
      run: async (job) => {
        runs.push(job.catalogEventId);
        if (job.catalogEventId === 'a') throw new Error('boom');
      },
    });
    queue.enqueue([{ catalogEventId: 'a' }, { catalogEventId: 'b' }]);
    await queue.idle();
    expect(runs).toEqual(['a', 'b']);
  });

  it('comparte el navegador con el QA: espera a que el QA termine', async () => {
    const gate = deferred();
    const order: string[] = [];
    const qa = withBrowserLock('qa', async () => {
      order.push('qa:inicio');
      await gate.promise;
      order.push('qa:fin');
    });
    const queue = createValidationQueue({
      delayMs: 0,
      run: async () => {
        order.push('validación');
      },
    });
    queue.enqueue([{ catalogEventId: 'a' }]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(['qa:inicio']);
    gate.resolve();
    await qa;
    await queue.idle();
    expect(order).toEqual(['qa:inicio', 'qa:fin', 'validación']);
  });
});

describe('withBrowserLock', () => {
  it('un QA en espera pasa antes que una validación que esperaba desde antes', async () => {
    const gate = deferred();
    const order: string[] = [];
    const first = withBrowserLock('validation', async () => {
      await gate.promise;
      order.push('validación-1');
    });
    const second = withBrowserLock('validation', async () => {
      order.push('validación-2');
    });
    const qa = withBrowserLock('qa', async () => {
      order.push('qa');
    });
    gate.resolve();
    await Promise.all([first, second, qa]);
    expect(order).toEqual(['validación-1', 'qa', 'validación-2']);
  });

  it('libera el navegador aunque el trabajo falle', async () => {
    await expect(withBrowserLock('qa', async () => Promise.reject(new Error('falló')))).rejects.toThrow('falló');
    await expect(withBrowserLock('validation', async () => 'ok')).resolves.toBe('ok');
  });
});
