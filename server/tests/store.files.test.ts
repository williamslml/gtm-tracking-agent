/** Archivos del plugin: escritura atómica, concurrencia, estado dañado y evidencias. */
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { dataDir, dataPath } from '../src/lib/data-dir.js';
import { withProcessLock } from '../src/lib/process-lock.js';
import { readTextIfExists, withFileTurn, writeTextAtomic } from '../src/store/atomic-file.js';
import { evidenceFolder, pruneEvidence, saveImageEvidence, saveJsonEvidence } from '../src/store/evidence.js';
import { propertyState, readState, updatePropertyState, updateState } from '../src/store/state.js';

const run = promisify(execFile);
const source = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url));

describe('escritura atómica', () => {
  it('reemplaza el archivo y no deja temporales', () => {
    const file = dataPath('carpeta', 'nota.md');
    writeTextAtomic(file, 'uno');
    writeTextAtomic(file, 'dos');
    expect(readTextIfExists(file)).toBe('dos');
    expect(readdirSync(dirname(file))).toEqual(['nota.md']);
  });

  it('si no puede reemplazar, conserva lo anterior y no deja temporales', () => {
    const file = dataPath('ocupado');
    mkdirSync(join(file, 'dentro'), { recursive: true });
    expect(() => writeTextAtomic(file, 'texto')).toThrow();
    expect(readdirSync(dataDir())).toEqual(['ocupado']);
  });

  // Solo Windows impide reemplazar un archivo de solo lectura o abierto en otro programa.
  it.runIf(process.platform === 'win32')('un archivo bloqueado se explica y queda como estaba', () => {
    const file = dataPath('nota.md');
    writeTextAtomic(file, 'uno');
    chmodSync(file, 0o444);
    try {
      expect(() => writeTextAtomic(file, 'dos')).toThrow(
        expect.objectContaining({
          code: 'CONFIG_ERROR',
          message: expect.stringMatching(/nota\.md.*quedó como estaba.*abierto en otro programa/s),
        })
      );
      expect(readTextIfExists(file)).toBe('uno');
      expect(readdirSync(dirname(file))).toEqual(['nota.md']);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('ignora la marca de orden de bytes que agregan otros editores', () => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(dataPath('nota.md'), '\uFEFF# Título');
    expect(readTextIfExists(dataPath('nota.md'))).toBe('# Título');
    expect(readTextIfExists(dataPath('no-existe.md'))).toBeNull();
  });

  it('un turno abandonado se recupera; el turno se suelta aunque falle', () => {
    const lock = dataPath('locks', 'prueba.turn');
    mkdirSync(lock, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(withFileTurn('prueba', () => 'listo')).toBe('listo');
    expect(() =>
      withFileTurn('prueba', () => {
        throw new Error('falló');
      })
    ).toThrow('falló');
    expect(existsSync(lock)).toBe(false);
  });

  it('una sesión lenta no suelta el turno que ya tomó otra', () => {
    const lock = dataPath('locks', 'prueba.turn');
    withFileTurn('prueba', () => {
      rmSync(lock, { recursive: true });
      mkdirSync(lock);
      writeFileSync(join(lock, 'otra-sesion'), '');
    });
    expect(readdirSync(lock)).toEqual(['otra-sesion']);
  });

  it('varios procesos que encuentran un turno abandonado no entran a la vez', async () => {
    const script = dataPath('turno.mjs');
    mkdirSync(dataPath('locks', 'prueba.turn'), { recursive: true });
    const old = new Date(Date.now() - 60_000);
    utimesSync(dataPath('locks', 'prueba.turn'), old, old);
    buildSync({
      entryPoints: [source('store/atomic-file.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: dataPath('atomic.mjs'),
    });
    writeFileSync(dataPath('cuenta'), '0');
    writeFileSync(
      script,
      `import { readFileSync, writeFileSync } from 'node:fs';
       import { withFileTurn } from ${JSON.stringify(pathToFileURL(dataPath('atomic.mjs')).href)};
       const file = ${JSON.stringify(dataPath('cuenta'))};
       for (let i = 0; i < 20; i++)
         withFileTurn('prueba', () => {
           const value = Number(readFileSync(file, 'utf8'));
           Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
           writeFileSync(file, String(value + 1));
         });`
    );
    await Promise.all([1, 2, 3].map(() => run(process.execPath, [script], { env: process.env })));
    expect(readFileSync(dataPath('cuenta'), 'utf8')).toBe('60');
    expect(readdirSync(dataPath('locks'))).toEqual([]);
  });

  it('lee un archivo de una versión anterior, con los campos que ya no se usan', () => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(
      dataPath('state.json'),
      JSON.stringify({
        version: 1,
        properties: { sitio: { activeWorkspaceId: '7', qaEnvironmentId: '2', trackingSdkTagId: '9' } },
        rejections: [{ propertyAlias: 'sitio', workspaceId: '7', rejectedBy: 'x', rejectedAt: 'x', note: null }],
        tagPlacement: { mode: 'split_by_type', pairs: [{ customHtmlProperty: 'a', listenerProperty: 'b' }] },
      })
    );
    updateState((state) => void (state.notesFolder = 'carpeta'));
    expect(readState()).toMatchObject({ notesFolder: 'carpeta', pendingItems: [] });
    expect(propertyState('sitio')).toMatchObject({ activeWorkspaceId: '7', publications: [] });
  });

  it('dos procesos que cambian el estado a la vez no pierden ningún cambio', async () => {
    const script = dataPath('escritor.mjs');
    mkdirSync(dataDir(), { recursive: true });
    buildSync({
      entryPoints: [source('store/state.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: dataPath('state.mjs'),
    });
    writeFileSync(
      script,
      `import { updateState } from ${JSON.stringify(pathToFileURL(dataPath('state.mjs')).href)};
       for (let i = 0; i < 25; i++) updateState((state) => { state.consents.push({ propertyAlias: process.argv[2], id: String(i) }); });`
    );
    await Promise.all(['a', 'b', 'c'].map((name) => run(process.execPath, [script, name], { env: process.env })));
    const { consents } = readState();
    expect(consents).toHaveLength(75);
    for (const name of ['a', 'b', 'c'])
      expect(consents.filter((item) => item.propertyAlias === name).map((item) => Number(item.id))).toEqual(
        Array.from({ length: 25 }, (_, i) => i)
      );
  });

  it('el cerrojo entre operaciones no deja pasar dos a la vez y avisa si no se libera', async () => {
    let active = 0;
    let peak = 0;
    const work = () =>
      withProcessLock('trabajo', async () => {
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
      });
    await Promise.all([work(), work(), work()]);
    expect(peak).toBe(1);
    await withProcessLock('otro', async () => {
      // Fuera de esta operación, el mismo nombre está ocupado.
      const outside = await new Promise<unknown>((resolve) => {
        queueOutside(() => void withProcessLock('otro', async () => 'entró', { waitMs: 100 }).then(resolve, resolve));
      });
      expect(outside).toMatchObject({ code: 'BUSY' });
    });
  });
});

/** Corre fuera del contexto asíncrono actual, como otra petición. */
const outsideJobs: Array<() => void> = [];
const outsideTimer = setInterval(() => outsideJobs.splice(0).forEach((job) => job()), 5);
outsideTimer.unref();
const queueOutside = (job: () => void) => outsideJobs.push(job);

describe('state.json', () => {
  it.each([
    ['cortado', '{"version":1,"pendingItems":[{"id"'],
    ['vacío', ''],
    ['null', 'null'],
    ['otra cosa', '[]'],
    ['sin versión', '{}'],
    ['una lista en null', '{"version":1,"pendingItems":null}'],
    ['una lista que es un objeto', '{"version":1,"consents":{}}'],
    ['un objeto que es una lista', '{"version":1,"properties":[]}'],
  ])('si está dañado (%s), falla y no lo reemplaza', (_case, text) => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(dataPath('state.json'), text);
    expect(() => readState()).toThrow(/dañado/);
    expect(() => updateState((state) => void (state.notesFolder = 'x'))).toThrow(/dañado/);
    expect(() => updatePropertyState('sitio', () => undefined)).toThrow(/dañado/);
    expect(readFileSync(dataPath('state.json'), 'utf8')).toBe(text);
  });

  it('no toca el de una versión más nueva del plugin', () => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(dataPath('state.json'), '{"version":2}');
    expect(() => updateState(() => undefined)).toThrow(/más nueva/);
    expect(readFileSync(dataPath('state.json'), 'utf8')).toBe('{"version":2}');
  });

  it('un cambio que falla a la mitad no se guarda', () => {
    updateState((state) => void (state.notesFolder = 'antes'));
    expect(() =>
      updateState((state) => {
        state.notesFolder = 'después';
        throw new Error('falló');
      })
    ).toThrow('falló');
    expect(readState().notesFolder).toBe('antes');
  });

  it('completa los campos que faltan y no confunde un nombre con una propiedad de Object', () => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(dataPath('state.json'), '{"version":1,"properties":{"sitio":{"activeWorkspaceId":"3"}}}');
    expect(readState().pendingItems).toEqual([]);
    expect(propertyState('sitio')).toMatchObject({ activeWorkspaceId: '3', writeConfirmed: null, publications: [] });
    expect(propertyState('constructor').writeConfirmed).toBeNull();
  });
});

describe('evidencias', () => {
  it('se guardan solo dentro de su carpeta', () => {
    const file = saveJsonEvidence('../../fuera/..\\x', { ok: true });
    expect(relative(evidenceFolder(), file)).not.toMatch(/\.\.|[\\/]/);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ok: true });
    expect(saveImageEvidence('data:image/jpeg;base64,AAAA')).toMatch(/\.jpg$/);
    expect(saveImageEvidence('AAAA')).toMatch(/\.png$/);
  });

  it('caducan a los 90 días', () => {
    const old = saveJsonEvidence('vieja', {});
    const recent = saveJsonEvidence('reciente', {});
    const day = 86_400_000;
    const past = (days: number) => new Date(Date.now() - days * day);
    utimesSync(old, past(91), past(91));
    utimesSync(recent, past(89), past(89));
    // Se lee antes que la vieja y no corta la limpieza.
    const folder = join(evidenceFolder(), '0-carpeta');
    mkdirSync(folder);
    utimesSync(folder, past(91), past(91));
    pruneEvidence();
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(folder)).toBe(true);
    expect(statSync(evidenceFolder()).isDirectory()).toBe(true);
  });
});
