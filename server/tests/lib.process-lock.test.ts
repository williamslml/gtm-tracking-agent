/** Cerrojo entre sesiones de Claude: procesos reales, dueño muerto, vencimiento y reentrada. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dataPath } from '../src/lib/data-dir.js';
import { withProcessLock, withPropertyLock } from '../src/lib/process-lock.js';

const lockFile = (name: string) =>
  dataPath('locks', `${createHash('sha256').update(name).digest('hex').slice(0, 24)}.json`);
const readLock = (name: string) =>
  JSON.parse(readFileSync(lockFile(name), 'utf8')) as { token: string; pid: number; expiresAt: number };
const plantLock = (name: string, text: string) => {
  mkdirSync(dirname(lockFile(name)), { recursive: true });
  writeFileSync(lockFile(name), text);
};
const record = (pid: number, expiresIn: number) =>
  JSON.stringify({ token: 'ajeno', pid, expiresAt: Date.now() + expiresIn });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => vi.useRealTimers());

describe('entre procesos', () => {
  let folder: string;
  let script: string;
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gtm-agent-lock-'));
    script = join(folder, 'worker.mjs');
    await build({
      stdin: {
        resolveDir: fileURLToPath(new URL('../src/lib', import.meta.url)),
        loader: 'ts',
        contents: `
          import { readFileSync, writeFileSync } from 'node:fs';
          import { withProcessLock } from './process-lock.ts';
          const [mode, file, rounds] = process.argv.slice(2);
          if (mode === 'hold') {
            await withProcessLock('compartido', async () => { console.log('listo'); await new Promise((r) => setTimeout(r, 60000)); });
          }
          for (let i = 0; i < Number(rounds); i++) {
            await withProcessLock('compartido', async () => {
              const value = Number(readFileSync(file, 'utf8'));
              await new Promise((r) => setTimeout(r, 10));
              writeFileSync(file, String(value + 1));
            });
          }
        `,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: script,
    });
  });
  afterAll(() => {
    for (const child of children) child.kill();
    rmSync(folder, { recursive: true, force: true });
  });

  const start = (...args: string[]) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    children.push(child);
    return child;
  };

  it('dos procesos nunca entran a la vez', async () => {
    const counter = join(folder, 'contador.txt');
    writeFileSync(counter, '0');
    const exits = await Promise.all(
      [start('count', counter, '5'), start('count', counter, '5')].map((child) => once(child, 'exit'))
    );
    expect(exits.map(([code]) => code)).toEqual([0, 0]);
    expect(readFileSync(counter, 'utf8')).toBe('10');
    expect(existsSync(lockFile('compartido'))).toBe(false);
  });

  it('otro proceso vivo hace esperar; si muere sin soltarlo, se recupera sin esperar el vencimiento', async () => {
    const child = start('hold');
    await once(child.stdout!, 'data');
    expect(readLock('compartido').pid).toBe(child.pid);
    await expect(withProcessLock('compartido', async () => 'no', { waitMs: 300 })).rejects.toMatchObject({
      code: 'BUSY',
    });

    child.kill();
    await once(child, 'exit');
    expect(readLock('compartido').expiresAt).toBeGreaterThan(Date.now() + 10_000);
    expect(await withProcessLock('compartido', async () => 'recuperado', { waitMs: 2_000 })).toBe('recuperado');
  });
});

describe('dueño y vencimiento', () => {
  it('recupera un cerrojo vencido aunque el proceso siga vivo', async () => {
    plantLock('x', record(process.pid, -1));
    expect(await withProcessLock('x', async () => readLock('x').token, { waitMs: 0 })).not.toBe('ajeno');
  });

  it('respeta uno vigente y dice el motivo que se le pidió', async () => {
    plantLock('x', record(process.pid, 60_000));
    const run = vi.fn(async () => undefined);
    await expect(withProcessLock('x', run, { waitMs: 0, busyMessage: 'Espera un momento.' })).rejects.toMatchObject({
      code: 'BUSY',
      message: 'Espera un momento.',
    });
    expect(run).not.toHaveBeenCalled();
    expect(readLock('x').token).toBe('ajeno');
  });

  it('un archivo dañado no bloquea para siempre', async () => {
    plantLock('x', '{a medias');
    expect(await withProcessLock('x', async () => 'ok', { waitMs: 0 })).toBe('ok');
  });

  it('se renueva mientras se usa', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    await withProcessLock('x', async () => {
      const first = readLock('x').expiresAt;
      vi.advanceTimersByTime(50_000);
      expect(readLock('x').expiresAt).toBeGreaterThan(first);
      expect(readLock('x').expiresAt).toBeGreaterThan(Date.now());
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('si otro ya lo recuperó, terminar no borra ni renueva el ajeno', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    await withProcessLock('x', async () => {
      plantLock('x', record(process.pid, 60_000));
      vi.advanceTimersByTime(20_000);
    });
    expect(readLock('x').token).toBe('ajeno');
  });
});

describe('uso', () => {
  it('es reentrante dentro de la misma operación y se suelta al final', async () => {
    const result = await withProcessLock('x', async () => {
      const outer = readLock('x').token;
      await withProcessLock('y', () =>
        withProcessLock('x', async () => expect(readLock('x').token).toBe(outer), { waitMs: 0 })
      );
      // Lo interno no suelta lo externo.
      expect(readLock('x').token).toBe(outer);
      return 'ok';
    });
    expect(result).toBe('ok');
    expect(existsSync(lockFile('x'))).toBe(false);
    expect(existsSync(lockFile('y'))).toBe(false);
  });

  it('dos operaciones del mismo proceso no comparten el cerrojo', async () => {
    const order: string[] = [];
    const job = (name: string) =>
      withProcessLock('x', async () => {
        order.push(`${name} entra`);
        await sleep(30);
        order.push(`${name} sale`);
      });
    await Promise.all([job('a'), job('b')]);
    expect(order).toEqual(['a entra', 'a sale', 'b entra', 'b sale']);
  });

  it('un error suelta el cerrojo y se propaga', async () => {
    await expect(withProcessLock('x', () => Promise.reject(new Error('falló')))).rejects.toThrow('falló');
    expect(existsSync(lockFile('x'))).toBe(false);
  });

  it('cancelar corta la espera sin ejecutar', async () => {
    plantLock('x', record(process.pid, 60_000));
    const controller = new AbortController();
    const run = vi.fn(async () => undefined);
    const waiting = withProcessLock('x', run, { signal: controller.signal });
    setTimeout(() => controller.abort(new Error('cancelado')), 50);
    await expect(waiting).rejects.toThrow('cancelado');
    expect(run).not.toHaveBeenCalled();
  });

  it('cancelada antes de entrar no ejecuta y suelta el cerrojo', async () => {
    const run = vi.fn(async () => undefined);
    await expect(withProcessLock('x', run, { signal: AbortSignal.abort(new Error('cancelado')) })).rejects.toThrow(
      'cancelado'
    );
    expect(run).not.toHaveBeenCalled();
    expect(existsSync(lockFile('x'))).toBe(false);
  });

  it('por propiedad: distintas no se esperan y el aviso nombra la ocupada', async () => {
    await withPropertyLock('uno', async () => {
      expect(await withPropertyLock('dos', async () => 'ok', { waitMs: 0 })).toBe('ok');
    });
    plantLock('property:uno', record(process.pid, 60_000));
    await expect(withPropertyLock('uno', async () => 'no', { waitMs: 0 })).rejects.toThrow(/"uno"/);
  });
});
