/**
 * Construye el SDK de tracking (`window.tracker`). No publica nada.
 *
 * Los sitios lo cargan desde jsDelivr, que sirve el archivo de este repositorio en un commit exacto.
 *
 * Entrada: `sdk/tracking-sdk.js` (fuente y versión) y `sdk/release.json` (repositorio, última
 * versión publicada con su commit y tamaños aprobados). La misma fuente y la misma versión de
 * esbuild producen los mismos bytes.
 *
 * Salida:
 *   - `sdk/releases/<versión>/`: el archivo que cargan los sitios. Una versión publicada no se reescribe.
 *   - `server/src/config/sdk-release.json`: dirección, integridad y tamaño que usa el plugin.
 *   - `sdk/README.md`: el código para instalarlo a mano, con la última versión publicada.
 *
 * Uso: `npm run sdk:build`. Con `--check` compara sin escribir. Con `--release` comprueba además
 * que el commit publicado contenga ese mismo archivo.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const FILE_NAME = 'tracking-sdk.min.js';
const ROOT = path.join(__dirname, '..');
const README = path.join(__dirname, 'README.md');
const MANIFEST = path.join(ROOT, 'server', 'src', 'config', 'sdk-release.json');

function buildSdk({ source, release } = {}) {
  const { transformSync } = require('esbuild');
  const code = source ?? fs.readFileSync(path.join(__dirname, 'tracking-sdk.js'), 'utf8').replace(/\r\n/g, '\n');
  const settings = release ?? JSON.parse(fs.readFileSync(path.join(__dirname, 'release.json'), 'utf8'));
  const version = /__trackingSdkVersion\s*=\s*'(\d+\.\d+\.\d+)'/.exec(code)?.[1];
  if (!version) throw new Error('No se encontró la versión en sdk/tracking-sdk.js.');
  const { repository, published } = settings;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('release.json: el repositorio va como usuario/nombre.');
  if (published && !/^[0-9a-f]{40}$/.test(published.commit))
    throw new Error('release.json: el commit va completo, con 40 caracteres.');

  const { code: minified } = transformSync(code, {
    loader: 'js',
    minify: true,
    target: 'es2020',
    legalComments: 'none',
  });
  const content = `/*! tracking-sdk ${version} | MIT */\n${minified.trimEnd()}\n`;
  const manifest = {
    repository,
    commit: published?.version === version ? published.commit : null,
    version,
    file: FILE_NAME,
    integrity: `sha384-${createHash('sha384').update(content).digest('base64')}`,
    bytes: Buffer.byteLength(content),
    gzipBytes: gzipSync(content, { level: 9 }).length,
  };
  for (const key of ['bytes', 'gzipBytes']) {
    if (manifest[key] > settings.sizeLimits[key] * 1.1) {
      throw new Error(
        `El SDK creció más de 10 %: ${key} ${manifest[key]} frente a ${settings.sizeLimits[key]} aprobados. Si es a propósito, actualiza sizeLimits en sdk/release.json.`
      );
    }
  }
  return { content, manifest };
}

/** Cada versión necesita su novedad: de ahí salen el aviso del plugin, el de la vista previa y el de GitHub. */
function checkChangelog({ versions }, version) {
  if (versions[0]?.version !== version)
    throw new Error(`Falta la novedad de la versión ${version} al comienzo de sdk/changelog.json.`);
  for (const item of versions) {
    const valid =
      /^\d+\.\d+\.\d+$/.test(item.version) &&
      ['recommended', 'optional'].includes(item.level) &&
      typeof item.note === 'string' &&
      item.note.length > 0 &&
      item.note.length <= 160;
    if (!valid)
      throw new Error(
        `sdk/changelog.json: revisa la versión ${item.version}. Lleva level (recommended u optional) y note, de hasta 160 caracteres.`
      );
  }
}

const INSTALL = /<!-- instalar:inicio -->[\s\S]*<!-- instalar:fin -->/;

/** Lo mismo que hace el tag del plugin (`server/src/gtm/tracking-sdk-install.ts`), escrito para leerlo. */
const installBlock = ({ repository, commit, version, file, integrity }) => `<!-- instalar:inicio -->

\`\`\`html
<!-- SDK de tracking ${version} -->
<script>
(function () {
  // Cola: guarda los eventos que se registran antes de que llegue el archivo.
  var queue = window.trackerQueue = window.trackerQueue || [];
  window.tracker = window.tracker || {
    registerEvent: function (config) { queue.push(['register', config]); },
    track: function (name, data) { queue.push(['track', name, data]); },
    ecommerce: function (name, data, ecommerce) { queue.push(['ecommerce', name, data, ecommerce]); }
  };

  // Clics y envíos que ocurren mientras el archivo viaja: el SDK los mide al llegar.
  var count = 0;
  function note(e) {
    if (window.__trackingSdkDispatcher) return;
    if (e.target && count++ < 20) queue.push(['early', e.type, e.target, location.pathname, Date.now()]);
  }
  document.addEventListener('click', note, true);
  document.addEventListener('submit', note, true);

  var script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/gh/${repository}@${commit}/sdk/releases/${version}/${file}';
  script.integrity = '${integrity}';
  script.crossOrigin = 'anonymous';
  script.async = true;
  document.head.appendChild(script);
})();
</script>
\`\`\`

<!-- instalar:fin -->`;

const releasePath = (version) => `sdk/releases/${version}/${FILE_NAME}`;
const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null);

function main(argv) {
  const { content, manifest } = buildSdk();
  checkChangelog(JSON.parse(fs.readFileSync(path.join(__dirname, 'changelog.json'), 'utf8')), manifest.version);
  const file = path.join(ROOT, releasePath(manifest.version));
  if (manifest.commit && read(file) !== content) {
    throw new Error(
      `La versión ${manifest.version} ya está publicada y su contenido no puede cambiar. Sube __trackingSdkVersion en sdk/tracking-sdk.js.`
    );
  }
  if (argv.includes('--release')) {
    if (!manifest.commit) throw new Error(`Falta el commit de la versión ${manifest.version} en sdk/release.json.`);
    const published = execFileSync('git', ['show', `${manifest.commit}:${releasePath(manifest.version)}`], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (published !== content) throw new Error(`El commit ${manifest.commit} no contiene este mismo archivo.`);
  }
  // Sin commit, la guía sigue mostrando la última versión publicada.
  const guide = read(README);
  if (!INSTALL.test(guide)) throw new Error('sdk/README.md: faltan las marcas del código de instalación.');
  const readme = manifest.commit ? guide.replace(INSTALL, () => installBlock(manifest)) : guide;
  if (argv.includes('--check')) {
    if (read(MANIFEST) !== serialize(manifest) || read(file) !== content || readme !== read(README))
      throw new Error('El SDK construido no coincide con la fuente. Ejecuta npm run sdk:build.');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    fs.writeFileSync(MANIFEST, serialize(manifest));
    if (readme !== guide) fs.writeFileSync(README, readme);
  }
  console.log(
    `SDK ${manifest.version}: ${manifest.bytes} bytes (${manifest.gzipBytes} comprimido), ${manifest.integrity}`
  );
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`No se pudo construir el SDK: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { FILE_NAME, buildSdk, checkChangelog, installBlock };
