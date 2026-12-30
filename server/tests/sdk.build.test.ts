/** Construcción del SDK (sdk/build.cjs): bytes repetibles, tamaño, integridad y `--check`. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import manifest from '../src/config/sdk-release.json' with { type: 'json' };

interface SdkManifest {
  repository: string;
  commit: string | null;
  version: string;
  file: string;
  integrity: string;
  bytes: number;
  gzipBytes: number;
}
interface SdkBuild {
  FILE_NAME: string;
  buildSdk(options?: { source?: string; release?: unknown }): { content: string; manifest: SdkManifest };
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const { buildSdk, FILE_NAME } = createRequire(import.meta.url)('../../sdk/build.cjs') as SdkBuild;
const source = "window.__trackingSdkVersion = '3.2.1'; window.tracker = {};";
const COMMIT = 'a'.repeat(40);
const unpublished = { repository: 'prueba/sdk', published: null };
const limits = { bytes: 1000, gzipBytes: 1000 };

describe('construcción', () => {
  it('la misma fuente da los mismos bytes', () => {
    expect(buildSdk()).toEqual(buildSdk());
  });

  it('el archivo de versión del plugin corresponde a la fuente actual', () => {
    expect(buildSdk().manifest).toEqual(manifest);
  });

  it('la integridad y los tamaños describen el contenido exacto', () => {
    const built = buildSdk({
      source,
      release: { repository: 'prueba/sdk', published: { version: '3.2.1', commit: COMMIT }, sizeLimits: limits },
    });
    expect(built.manifest).toMatchObject({
      repository: 'prueba/sdk',
      commit: COMMIT,
      version: '3.2.1',
      file: FILE_NAME,
      integrity: `sha384-${createHash('sha384').update(built.content).digest('base64')}`,
      bytes: Buffer.byteLength(built.content),
    });
    expect(built.content.startsWith('/*! tracking-sdk 3.2.1 | MIT */\n')).toBe(true);
  });

  it('cabe en el tamaño aprobado', () => {
    const { sizeLimits } = JSON.parse(readFileSync(join(root, 'sdk', 'release.json'), 'utf8')) as {
      sizeLimits: typeof limits;
    };
    const { manifest: built } = buildSdk();
    expect(built.bytes).toBeLessThanOrEqual(sizeLimits.bytes * 1.1);
    expect(built.gzipBytes).toBeLessThanOrEqual(sizeLimits.gzipBytes * 1.1);
  });

  it('se detiene si crece más de 10 % sobre lo aprobado', () => {
    const { bytes, gzipBytes } = buildSdk({ source, release: { ...unpublished, sizeLimits: limits } }).manifest;
    const build = (sizeLimits: typeof limits) => () => buildSdk({ source, release: { ...unpublished, sizeLimits } });
    expect(build({ bytes: Math.ceil(bytes / 1.1), gzipBytes })).not.toThrow();
    expect(build({ bytes: Math.floor(bytes / 1.1) - 1, gzipBytes })).toThrow(/creció más de 10 %: bytes/);
    expect(build({ bytes, gzipBytes: Math.floor(gzipBytes / 1.1) - 1 })).toThrow(/creció más de 10 %: gzipBytes/);
  });

  it('exige versión en la fuente, y un repositorio y un commit bien escritos', () => {
    expect(() => buildSdk({ source: 'window.x = 1', release: { ...unpublished, sizeLimits: limits } })).toThrow(
      /versión/
    );
    expect(() =>
      buildSdk({ source, release: { ...unpublished, repository: 'sin-usuario', sizeLimits: limits } })
    ).toThrow(/usuario/);
    for (const commit of ['main', 'aaaaaaa', 'sdk-v3.2.1']) {
      expect(() =>
        buildSdk({ source, release: { ...unpublished, published: { version: '3.2.1', commit }, sizeLimits: limits } })
      ).toThrow(/commit/);
    }
  });

  it('una versión nueva no usa el commit de la anterior', () => {
    expect(
      buildSdk({
        source,
        release: { ...unpublished, published: { version: '3.2.0', commit: COMMIT }, sizeLimits: limits },
      }).manifest.commit
    ).toBeNull();
  });
});

describe('línea de comandos', () => {
  let copy: string;
  const target = () => join(copy, 'server', 'src', 'config', 'sdk-release.json');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(copy, 'sdk', 'build.cjs'), ...args], { encoding: 'utf8' });

  // Sobre una copia: la prueba nunca escribe en el repositorio.
  beforeEach(() => {
    copy = mkdtempSync(join(tmpdir(), 'gtm-agent-sdk-build-'));
    mkdirSync(join(copy, 'sdk'));
    cpSync(join(root, 'sdk', 'releases'), join(copy, 'sdk', 'releases'), { recursive: true });
    for (const file of ['build.cjs', 'tracking-sdk.js', 'release.json', 'changelog.json', 'README.md'])
      cpSync(join(root, 'sdk', file), join(copy, 'sdk', file));
    mkdirSync(join(copy, 'server', 'src', 'config'), { recursive: true });
    cpSync(join(root, 'server', 'src', 'config', 'sdk-release.json'), target());
    symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'junction');
  });
  afterEach(() => {
    rmSync(join(copy, 'node_modules'), { force: true });
    rmSync(copy, { recursive: true, force: true });
  });

  const { version } = buildSdk().manifest;
  const built = () => join(copy, 'sdk', 'releases', version, FILE_NAME);
  const publish = (commit: string | null) =>
    writeFileSync(
      join(copy, 'sdk', 'release.json'),
      JSON.stringify({
        repository: 'prueba/sdk',
        published: commit && { version, commit },
        sizeLimits: { bytes: 60000, gzipBytes: 19500 },
      })
    );
  const changeSource = () =>
    writeFileSync(
      join(copy, 'sdk', 'tracking-sdk.js'),
      `${readFileSync(join(copy, 'sdk', 'tracking-sdk.js'), 'utf8')}\nwindow.__otro = 1;\n`
    );
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'core.autocrlf=false', ...args], {
      cwd: copy,
      encoding: 'utf8',
    }).trim();

  it('--check acepta el archivo actual', () => {
    expect(run('--check')).toMatchObject({ stderr: '', status: 0 });
  });

  it('--check falla si la fuente cambió sin reconstruir, y reconstruir lo arregla', () => {
    publish(null);
    expect(run().status).toBe(0);
    changeSource();
    const before = readFileSync(target(), 'utf8');
    const failed = run('--check');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('no coincide con la fuente');
    expect(readFileSync(target(), 'utf8')).toBe(before);

    expect(run().status).toBe(0);
    expect(readFileSync(target(), 'utf8')).not.toBe(before);
    expect(run('--check').status).toBe(0);
    const written = JSON.parse(readFileSync(target(), 'utf8')) as SdkManifest;
    expect(written.integrity).toBe(`sha384-${createHash('sha384').update(readFileSync(built())).digest('base64')}`);
  });

  it('al publicar, la guía muestra el código de instalación de esa versión; sin publicar, no cambia', () => {
    const guide = () => readFileSync(join(copy, 'sdk', 'README.md'), 'utf8').replace(/\r\n/g, '\n');
    const before = guide();
    publish(null);
    expect(run().status).toBe(0);
    expect(guide()).toBe(before);
    publish(COMMIT);
    expect(run().status).toBe(0);
    expect(guide()).toContain(`prueba/sdk@${COMMIT}/sdk/releases/${version}/${FILE_NAME}`);
    expect(guide()).toContain(manifest.integrity);
    expect(run('--check').status).toBe(0);
    writeFileSync(join(copy, 'sdk', 'README.md'), guide().replace(COMMIT, 'b'.repeat(40)));
    expect(run('--check').status).toBe(1);
  });

  it('no construye una versión sin su novedad', () => {
    writeFileSync(
      join(copy, 'sdk', 'changelog.json'),
      JSON.stringify({ versions: [{ version: '1.0.0', level: 'optional', note: 'x' }] })
    );
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining('Falta la novedad') });
  });

  it('una versión publicada no se reescribe', () => {
    publish(COMMIT);
    changeSource();
    const before = readFileSync(built(), 'utf8');
    const failed = run();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('ya está publicada');
    expect(readFileSync(built(), 'utf8')).toBe(before);
  });

  it('--release exige un commit que contenga ese archivo', () => {
    publish(null);
    expect(run('--check', '--release').stderr).toContain('Falta el commit');
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'vacío');
    publish(git('rev-parse', 'HEAD'));
    expect(run('--release').status).toBe(1);
    git('add', 'sdk/releases');
    git('commit', '-q', '-m', 'sdk');
    publish(git('rev-parse', 'HEAD'));
    expect(run('--release')).toMatchObject({ stderr: '', status: 0 });
    expect(JSON.parse(readFileSync(target(), 'utf8')).commit).toBe(git('rev-parse', 'HEAD'));
  });
});
