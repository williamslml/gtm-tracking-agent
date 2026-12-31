/**
 * Empaqueta el servidor en plugin/server/, sin dependencias externas.
 *   node scripts/build-plugin.mjs           escribe el resultado
 *   node scripts/build-plugin.mjs --check   falla si lo versionado no coincide
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'plugin', 'server');
const text = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const { version } = JSON.parse(text(join(root, 'plugin', '.claude-plugin', 'plugin.json')));
const sdk = JSON.parse(text(join(root, 'server', 'src', 'config', 'sdk-release.json')));
const finder = createRequire(join(root, 'server', 'package.json')).resolve('@medv/finder');

/** Playwright lee dos JSON desde su carpeta: aquí quedan dentro del paquete. */
const inlinePlaywrightJson = {
  name: 'inline-playwright-json',
  setup({ onLoad }) {
    onLoad({ filter: /playwright-core[\\/]lib[\\/]coreBundle\.js$/ }, ({ path }) => {
      let contents = readFileSync(path, 'utf8');
      for (const name of ['package.json', 'browsers.json']) {
        const pattern = new RegExp(`require\\([\\w.]+\\.join\\(packageRoot, "${name}"\\)\\)`, 'g');
        if ((contents.match(pattern) ?? []).length !== 1)
          throw new Error(`Playwright cambió la forma de leer ${name}. Revisa scripts/build-plugin.mjs.`);
        const json = JSON.stringify(JSON.parse(readFileSync(join(dirname(path), '..', name), 'utf8')));
        contents = contents.replace(pattern, () => `(${json})`);
      }
      return { contents, loader: 'js' };
    });
  },
};

/** Licencias de lo que viaja dentro del paquete. */
function licenses(inputs) {
  const folders = new Set(
    Object.keys(inputs).flatMap((path) => path.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] ?? [])
  );
  const texts = new Map();
  for (const folder of [...folders].sort()) {
    const { name, version: packageVersion, license } = JSON.parse(text(join(root, folder, 'package.json')));
    const files = readdirSync(join(root, folder))
      .filter((file) => /^(licen[cs]e|notice|thirdpartynotices)/i.test(file))
      .sort();
    // Playwright trae otras bibliotecas ya empaquetadas, con sus avisos junto a cada archivo.
    const bundled = Object.keys(inputs)
      .filter((path) => path.startsWith(`${folder}/`) && existsSync(join(root, `${path}.LICENSE`)))
      .sort()
      .map((path) => `${path.slice(folder.length + 1)}.LICENSE`);
    texts.set(
      `${name}@${packageVersion}`,
      [
        `${name}@${packageVersion} (${license ?? 'ver texto'})`,
        ...[...files, ...bundled].map((file) => text(join(root, folder, file)).trim()),
      ].join('\n\n')
    );
  }
  return `${[...texts.keys()]
    .sort()
    .map((key) => texts.get(key))
    .join(`\n\n${'-'.repeat(78)}\n\n`)}\n`;
}

export async function bundle() {
  const { outputFiles, metafile } = await build({
    absWorkingDir: root,
    entryPoints: ['server/src/index.ts'],
    outdir: out,
    outExtension: { '.js': '.mjs' },
    chunkNames: 'chunks/[name]-[hash]',
    splitting: true,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    minifySyntax: true,
    minifyWhitespace: true,
    // Playwright con otros navegadores: el plugin no los usa.
    external: ['chromium-bidi/*'],
    legalComments: 'none',
    metafile: true,
    plugins: [inlinePlaywrightJson],
    define: {
      // La versión publicada, no la fuente: es la que tienen los sitios.
      __SDK_SOURCE__: JSON.stringify(text(join(root, 'sdk', 'releases', sdk.version, sdk.file))),
      __FINDER_SOURCE__: JSON.stringify(text(finder)),
      __PLUGIN_VERSION__: JSON.stringify(version),
    },
    banner: {
      js: "import{createRequire as _cr}from'node:module';import{fileURLToPath as _fu}from'node:url';import{dirname as _dn}from'node:path';const require=_cr(import.meta.url),__filename=_fu(import.meta.url),__dirname=_dn(__filename);",
    },
    logLevel: 'warning',
  });
  return new Map(
    /** @type {[string, Buffer][]} */ ([
      ...outputFiles.map((file) => [relative(out, file.path).replaceAll('\\', '/'), Buffer.from(file.contents)]),
      ['THIRD_PARTY_LICENSES.txt', Buffer.from(licenses(metafile.inputs))],
    ])
  );
}

// Por una ruta enlazada, `argv[1]` no es la ruta real y la comprobación no correría.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await bundle();
  if (process.argv.includes('--check')) {
    const outdated = [...files].filter(
      ([name, content]) => !existsSync(join(out, name)) || !readFileSync(join(out, name)).equals(content)
    );
    const extra = existsSync(out)
      ? readdirSync(out, { recursive: true, withFileTypes: true }).filter(
          (item) => item.isFile() && !files.has(relative(out, join(item.parentPath, item.name)).replaceAll('\\', '/'))
        )
      : [];
    if (outdated.length || extra.length) {
      console.error('plugin/server no coincide con el código. Ejecuta npm run build y agrega el resultado.');
      process.exit(1);
    }
  } else {
    rmSync(out, { recursive: true, force: true });
    for (const [name, content] of files) {
      mkdirSync(dirname(join(out, name)), { recursive: true });
      writeFileSync(join(out, name), content);
    }
  }
  for (const [name, content] of files) console.log(`${name}: ${Math.round(content.length / 1024)} KB`);
}
