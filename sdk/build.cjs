/**
 * Construye el SDK de tracking (`window.tracker`). No publica nada.
 *
 * Los sitios lo cargan desde jsDelivr, que sirve el archivo de este repositorio en un commit exacto.
 *
 * Entrada: `sdk/tracking-sdk.js` (fuente y versión) y `sdk/release.json` (repositorio, última
 * versión publicada con su commit y su huella, y tamaños aprobados). La misma fuente y la misma versión de
 * esbuild producen los mismos bytes.
 *
 * Salida, siempre de la última versión publicada:
 *   - `server/src/config/sdk-release.json`: dirección, integridad y tamaño que usa el plugin.
 *   - `sdk/README.md`: el código para instalarlo a mano.
 *
 * Si la fuente tiene una versión pendiente, se construye y se valida sin escribir su archivo.
 *
 * Uso: `npm run sdk:build`.
 *   --check          compara sin escribir.
 *   --release        comprueba además que el commit publicado contenga ese mismo archivo.
 *   --release-file   escribe `sdk/releases/<versión>/` de la versión pendiente. Es un paso de quien publica.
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

const describe = (content, { repository, commit, version }) => ({
  repository,
  commit,
  version,
  file: FILE_NAME,
  integrity: `sha384-${createHash('sha384').update(content).digest('base64')}`,
  bytes: Buffer.byteLength(content),
  gzipBytes: gzipSync(content, { level: 9 }).length,
});

/** @param {{ source?: string, release?: any }} [options] */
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
    // La fuente tiene respaldos para navegadores antiguos: con sintaxis posterior no llegarían ni a leerla.
    target: 'es5',
    legalComments: 'none',
  });
  const content = `/*! tracking-sdk ${version} | MIT */\n${minified.trimEnd()}\n`;
  const manifest = describe(content, {
    repository,
    commit: published?.version === version ? published.commit : null,
    version,
  });
  for (const key of ['bytes', 'gzipBytes']) {
    if (manifest[key] > settings.sizeLimits[key] * 1.1) {
      throw new Error(
        `El SDK creció más de 10 %: ${key} ${manifest[key]} frente a ${settings.sizeLimits[key]} aprobados. Si es a propósito, actualiza sizeLimits en sdk/release.json.`
      );
    }
  }
  return { content, manifest };
}

/**
 * Cada versión necesita su novedad: de ahí salen el aviso del plugin, el de la vista previa y el de GitHub.
 * La de una versión sin publicar va en `pending`, que ningún aviso lee.
 */
function checkChangelog({ versions, pending }, { version, published }) {
  if (versions[0]?.version !== published)
    throw new Error(`Falta la novedad de la versión ${published} al comienzo de sdk/changelog.json.`);
  if (version !== published && pending?.version !== version)
    throw new Error(`Falta la novedad de la versión ${version} en pending, dentro de sdk/changelog.json.`);
  if (version === published && pending)
    throw new Error(`sdk/changelog.json: la versión ${version} ya está publicada. Quita pending.`);
  for (const item of [...(pending ? [pending] : []), ...versions]) {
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

  // Si el sitio ya cargó el SDK por otro lado, no lo pide otra vez.
  if (window.__trackingSdkDispatcher) return;

  // Clics y envíos que ocurren mientras el archivo viaja: el SDK los mide al llegar.
  var count = 0;
  function note(e) {
    if (window.__trackingSdkDispatcher) {
      document.removeEventListener('click', note, true);
      document.removeEventListener('submit', note, true);
      return;
    }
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
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const readIfExists = (file) => (fs.existsSync(file) ? read(file) : null);

const report = (label, { version, bytes, gzipBytes, integrity }) =>
  console.log(`SDK ${version} (${label}): ${bytes} bytes (${gzipBytes} comprimido), ${integrity}`);
const isNewer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

function main(argv) {
  const { content, manifest: built } = buildSdk();
  const { repository, published } = JSON.parse(read(path.join(__dirname, 'release.json')));
  if (!published) throw new Error('Falta la versión publicada en sdk/release.json.');
  const { version } = built;
  const isPending = version !== published.version;
  if (isPending && !isNewer(version, published.version))
    throw new Error(`La versión ${version} es anterior a la publicada, ${published.version}.`);
  checkChangelog(JSON.parse(read(path.join(__dirname, 'changelog.json'))), { version, published: published.version });

  const ownFile = path.join(ROOT, releasePath(version));
  const publishedContent = readIfExists(path.join(ROOT, releasePath(published.version)));
  if (publishedContent === null) throw new Error(`Falta ${releasePath(published.version)}.`);
  const manifest = describe(publishedContent, { repository, ...published });
  if (manifest.integrity !== published.integrity)
    throw new Error(
      `${releasePath(published.version)} no coincide con la huella de sdk/release.json: una versión publicada no puede cambiar.`
    );
  if (!isPending && publishedContent !== content) {
    throw new Error(
      `La versión ${version} ya está publicada y su contenido no puede cambiar. Sube __trackingSdkVersion en sdk/tracking-sdk.js.`
    );
  }
  if (argv.includes('--release-file')) {
    if (!isPending) throw new Error(`La versión ${version} ya está publicada. No hay un archivo nuevo que escribir.`);
    fs.mkdirSync(path.dirname(ownFile), { recursive: true });
    fs.writeFileSync(ownFile, content);
  } else if (isPending && fs.existsSync(ownFile) && read(ownFile) !== content) {
    throw new Error(
      `${releasePath(version)} no coincide con la fuente. Ejecuta node sdk/build.cjs --release-file antes de publicar.`
    );
  }
  if (argv.includes('--release')) {
    let committed = null;
    try {
      committed = execFileSync('git', ['show', `${published.commit}:${releasePath(published.version)}`], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // El commit no está en este repositorio o no tiene el archivo: se explica abajo.
    }
    if (committed !== publishedContent)
      throw new Error(`El commit ${published.commit} no contiene este mismo archivo.`);
  }

  const guide = read(README);
  if (!INSTALL.test(guide)) throw new Error('sdk/README.md: faltan las marcas del código de instalación.');
  const readme = guide.replace(INSTALL, () => installBlock(manifest));
  if (argv.includes('--check')) {
    if (readIfExists(MANIFEST) !== serialize(manifest) || readme !== guide)
      throw new Error('El manifiesto o la guía no corresponden a la versión publicada. Ejecuta npm run sdk:build.');
  } else {
    if (readIfExists(MANIFEST) !== serialize(manifest)) fs.writeFileSync(MANIFEST, serialize(manifest));
    if (readme !== guide) fs.writeFileSync(README, readme);
  }
  report('publicado', manifest);
  if (isPending) report('pendiente de publicar', built);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`No se pudo construir el SDK: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

module.exports = { FILE_NAME, buildSdk, checkChangelog, installBlock };
