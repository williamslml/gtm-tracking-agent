/** Construcción del SDK (sdk/build.cjs): bytes repetibles, tamaño, integridad y `--check`. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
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
  installBlock(manifest: SdkManifest): string;
  buildSdk(options?: { source?: string; release?: unknown }): { content: string; manifest: SdkManifest };
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const { buildSdk, installBlock, FILE_NAME } = createRequire(import.meta.url)('../../sdk/build.cjs') as SdkBuild;
const source = "window.__trackingSdkVersion = '3.2.1'; window.tracker = {};";
const COMMIT = 'a'.repeat(40);
const unpublished = { repository: 'prueba/sdk', published: null };
const limits = { bytes: 1000, gzipBytes: 1000 };

describe('construcción', () => {
  it('la misma fuente da los mismos bytes', () => {
    expect(buildSdk()).toEqual(buildSdk());
  });

  it('conserva la sintaxis que entienden los navegadores antiguos', () => {
    expect(() => parse(buildSdk().content, { ecmaVersion: 5 })).not.toThrow();
  });

  it('el archivo de versión del plugin describe la última publicada, aunque la fuente vaya adelante', () => {
    const { published, repository } = JSON.parse(readFileSync(join(root, 'sdk', 'release.json'), 'utf8')) as {
      repository: string;
      published: { version: string; commit: string; integrity: string };
    };
    const file = readFileSync(join(root, 'sdk', 'releases', published.version, FILE_NAME));
    expect(manifest).toMatchObject({
      repository,
      ...published,
      bytes: file.length,
      integrity: `sha384-${createHash('sha384').update(file).digest('base64')}`,
    });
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
    expect(built.bytes).toBeLessThanOrEqual(sizeLimits.bytes);
    expect(built.gzipBytes).toBeLessThanOrEqual(sizeLimits.gzipBytes);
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

describe('código de instalación', () => {
  /** Ejecuta el código de la guía en una página de mentira. */
  const install = (window: Record<string, unknown>) => {
    const code = /<script>([\s\S]*)<\/script>/.exec(installBlock(manifest))![1]!;
    const listeners = new Map<string, (event: object) => void>();
    const scripts: Record<string, unknown>[] = [];
    const document = {
      addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
      createElement: () => ({}),
      head: { appendChild: (script: Record<string, unknown>) => scripts.push(script) },
    };
    new Function('window', 'document', 'location', code)(window, document, { pathname: '/' });
    return { listeners, scripts };
  };

  it('pide el archivo exacto, anota los clics tempranos y deja de escuchar cuando el SDK llega', () => {
    const window: Record<string, unknown> = {};
    const { listeners, scripts } = install(window);
    expect(scripts).toEqual([
      expect.objectContaining({
        src: expect.stringContaining(`@${manifest.commit}/sdk/releases/${manifest.version}/`),
        integrity: manifest.integrity,
        crossOrigin: 'anonymous',
      }),
    ]);
    listeners.get('click')!({ type: 'click', target: {} });
    expect(window.trackerQueue).toHaveLength(1);
    window.__trackingSdkDispatcher = true;
    listeners.get('click')!({ type: 'click', target: {} });
    expect(window.trackerQueue).toHaveLength(1);
    expect(listeners.size).toBe(0);
  });

  it('no pide el SDK si el sitio ya lo tiene', () => {
    expect(install({ __trackingSdkDispatcher: true })).toEqual({ listeners: new Map(), scripts: [] });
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

  const PENDING = '9.0.0';
  const at = (...parts: string[]) => join(copy, 'sdk', ...parts);
  const built = (version: string) => at('releases', version, FILE_NAME);
  const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;
  const news = (version: string) => ({ version, level: 'optional', note: 'x' });
  const published = { version: manifest.version, commit: manifest.commit, integrity: manifest.integrity };
  const setSource = (version: string, extra = '') =>
    writeFileSync(at('tracking-sdk.js'), `window.__trackingSdkVersion = '${version}'; window.tracker = {};${extra}\n`);
  const integrityOf = (version: string) =>
    `sha384-${createHash('sha384')
      .update(readFileSync(built(version)))
      .digest('base64')}`;
  const setRelease = (value: { version: string; commit: string; integrity: string } | null) =>
    writeFileSync(
      at('release.json'),
      JSON.stringify({ ...json<object>(join(root, 'sdk', 'release.json')), published: value })
    );
  const setNews = (versions: string[], pending?: string) =>
    writeFileSync(
      at('changelog.json'),
      JSON.stringify({ ...(pending && { pending: news(pending) }), versions: versions.map(news) })
    );
  /** Una versión pendiente, con su novedad y sin su archivo. */
  const prepare = (extra = '') => {
    setSource(PENDING, extra);
    setNews([published.version], PENDING);
  };
  /** Los pasos de quien publica, con el commit que se indique. */
  const publish = (commit: string) => {
    prepare();
    expect(run('--release-file')).toMatchObject({ stderr: '', status: 0 });
    setRelease({ version: PENDING, commit, integrity: integrityOf(PENDING) });
    setNews([PENDING, published.version]);
  };
  const snapshot = () =>
    ['sdk', 'server']
      .flatMap((folder) => readdirSync(join(copy, folder), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path): [string, string] => [path, readFileSync(path, 'utf8')]);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'core.autocrlf=false', ...args], {
      cwd: copy,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();

  it('--check acepta el repositorio como está', () => {
    expect(run('--check')).toMatchObject({ stderr: '', status: 0 });
  });

  it('con una versión pendiente, construir y comprobar no cambia ningún archivo ni lo que instala el plugin', () => {
    prepare();
    const before = snapshot();
    for (const args of [[], ['--check']]) {
      const result = run(...args);
      expect(result).toMatchObject({ stderr: '', status: 0 });
      expect(result.stdout).toContain(`SDK ${PENDING} (pendiente de publicar)`);
      expect(result.stdout).toContain(`SDK ${published.version} (publicado)`);
    }
    expect(snapshot()).toEqual(before);
    expect(json(target())).toEqual(manifest);
  });

  it('la pendiente se valida: tamaño, novedad y que sea posterior a la publicada', () => {
    prepare(`window.x = '${'a'.repeat(70_000)}';`);
    expect(run('--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('creció más de 10 %') });
    prepare();
    setNews([published.version]);
    expect(run('--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('en pending') });
    setNews(['1.0.0'], PENDING);
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining('Falta la novedad') });
    setSource('1.0.0');
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining('es anterior a la publicada') });
  });

  it('--release-file escribe solo el archivo pendiente, y --check avisa si después cambia la fuente', () => {
    prepare();
    const before = snapshot();
    expect(run('--release-file').status).toBe(0);
    const after = new Map(snapshot());
    for (const [path, content] of before) expect(after.get(path)).toBe(content);
    expect(after.size).toBe(before.length + 1);
    expect(readFileSync(built(PENDING), 'utf8')).toContain(`tracking-sdk ${PENDING}`);
    expect(run('--check').status).toBe(0);

    prepare('window.otro = 1;');
    expect(run('--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('no coincide con la fuente') });
    expect(run('--release-file').status).toBe(0);
    expect(run('--check').status).toBe(0);
  });

  it('al publicar, el plugin y la guía pasan a esa versión', () => {
    const guide = () => readFileSync(at('README.md'), 'utf8').replace(/\r\n/g, '\n');
    publish(COMMIT);
    expect(run('--check')).toMatchObject({ status: 1, stderr: expect.stringContaining('npm run sdk:build') });
    expect(run().status).toBe(0);
    const written = json<SdkManifest>(target());
    expect(written).toMatchObject({ version: PENDING, commit: COMMIT });
    expect(written.integrity).toBe(
      `sha384-${createHash('sha384')
        .update(readFileSync(built(PENDING)))
        .digest('base64')}`
    );
    expect(guide()).toContain(`@${COMMIT}/sdk/releases/${PENDING}/${FILE_NAME}`);
    expect(guide()).toContain(written.integrity);
    expect(run('--check').status).toBe(0);
    writeFileSync(at('README.md'), guide().replace(COMMIT, 'b'.repeat(40)));
    expect(run('--check').status).toBe(1);
  });

  it('una versión publicada no se reescribe', () => {
    publish(COMMIT);
    expect(run().status).toBe(0);
    setSource(PENDING, 'window.otro = 1;');
    const before = readFileSync(built(PENDING), 'utf8');
    for (const args of [[], ['--check'], ['--release-file']])
      expect(run(...args)).toMatchObject({ status: 1, stderr: expect.stringContaining('ya está publicada') });
    expect(readFileSync(built(PENDING), 'utf8')).toBe(before);
  });

  it('un archivo publicado que cambió se detecta, también con otra versión pendiente', () => {
    prepare();
    writeFileSync(built(published.version), `${readFileSync(built(published.version), 'utf8')}window.otro = 1;\n`);
    const before = readFileSync(target(), 'utf8');
    for (const args of [[], ['--check'], ['--release-file']])
      expect(run(...args)).toMatchObject({ status: 1, stderr: expect.stringContaining('no coincide con la huella') });
    expect(readFileSync(target(), 'utf8')).toBe(before);
  });

  it('no sigue sin una versión publicada', () => {
    setRelease(null);
    expect(run()).toMatchObject({ status: 1, stderr: expect.stringContaining('Falta la versión publicada') });
  });

  it('--release exige que el commit publicado contenga ese archivo, también con otra versión pendiente', () => {
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'vacío');
    prepare();
    setRelease({ ...published, commit: git('rev-parse', 'HEAD') });
    expect(run('--release')).toMatchObject({ status: 1, stderr: expect.stringContaining('no contiene') });
    git('add', 'sdk/releases');
    git('commit', '-q', '-m', 'sdk');
    setRelease({ ...published, commit: git('rev-parse', 'HEAD') });
    expect(run('--release')).toMatchObject({ stderr: '', status: 0 });
    expect(run('--check', '--release').status).toBe(0);
    expect(json<SdkManifest>(target()).commit).toBe(git('rev-parse', 'HEAD'));
  });
});
