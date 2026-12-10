/**
 * Construcción del paquete del SDK de tracking (`window.tracker`). Nada se
 * publica desde aquí: cada espacio de GTM Tracking Agent sirve el SDK desde su propio Worker,
 * en la cuenta de Cloudflare de quien lo organiza (ver `sdk/README.md`).
 *
 * Entrada: `sdk/tracking-sdk.js` (core) y `sdk/tracker-qa.js` (overlays), más
 * `sdk/release.json` (versión mínima de la app y notas de la versión).
 * Salida (determinista: la misma fuente y la misma versión de esbuild producen
 * los mismos bytes, sin fechas ni rutas del equipo):
 *   - `tracking-sdk.js` y `tracker-qa.js`, minificados y con un comentario de versión.
 *   - `sdk-manifest.json`: `{ schema, version, files: [{ name, sha256, bytes }], minAppVersion, notes }`.
 *
 * Uso: `npm run sdk:build` (salida en `sdk/dist/`) o
 * `node sdk/build.cjs --out <carpeta>`. Lo usan también la creación y la
 * actualización de espacios (`apps/desktop/src/sdk-assets.cjs`) y el flujo de
 * lanzamiento (`.github/workflows/release-sdk.yml`).
 *
 * Origen de los overlays: por defecto no se inyecta ninguno y `tracker-qa.js`
 * usa el Worker del espacio del que se cargó (`<origen>/qa/verify` y
 * `<origen>/qa/picks/:id`, ver docs/SECURITY.md §30). Solo para la web se
 * inyecta el backend con `GTM_AGENT_SDK_API_ORIGIN`, y entonces usa
 * `POST <origen>/api/qa-links/verify` y `<origen>/api/element-picks/:id`.
 */
'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** Archivos que sirve el espacio: el core y el módulo de overlays (cargado bajo demanda por el core). */
const ASSET_NAMES = Object.freeze(['tracking-sdk.js', 'tracker-qa.js']);
const MANIFEST_NAME = 'sdk-manifest.json';
const MANIFEST_SCHEMA = 1;
/** Ruta pública (mayor estable) bajo la que cada Worker sirve estos archivos. */
const PUBLIC_PATH = '/sdk/v1';
const SEMVER = /^\d+\.\d+\.\d+$/;

function minify(source) {
  // Requerido aquí para que quien solo lee las constantes no necesite esbuild.
  const esbuild = require('esbuild');
  return esbuild.transformSync(source, { loader: 'js', minify: true, target: 'es2020', legalComments: 'none' }).code;
}

/**
 * Versión del SDK: sale de las propias fuentes (el core la publica en
 * `__trackingSdkVersion` y el módulo de overlays en `QA_VERSION`, y el módulo
 * avisa si no coinciden), nunca de un archivo aparte que pueda desalinearse.
 */
function readVersion(core, qa) {
  const coreVersion = /__trackingSdkVersion\s*=\s*'(\d+\.\d+\.\d+)'/.exec(core)?.[1];
  const qaVersion = /QA_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/.exec(qa)?.[1];
  if (!coreVersion || !qaVersion) throw new Error('No se encontró la versión en las fuentes del SDK.');
  if (coreVersion !== qaVersion) throw new Error(`Las versiones del SDK no coinciden: core ${coreVersion}, overlays ${qaVersion}.`);
  return coreVersion;
}

/** Solo el origen que normaliza `URL`: se inserta dentro de un literal de JavaScript. */
function normalizeApiOrigin(value) {
  const configured = String(value ?? '').trim();
  if (!configured) return '';
  let url;
  try { url = new URL(configured); } catch { throw new Error(`GTM_AGENT_SDK_API_ORIGIN no es una dirección válida: ${configured}`); }
  if (url.protocol !== 'https:') throw new Error('GTM_AGENT_SDK_API_ORIGIN debe empezar con https://.');
  if (url.username || url.password) throw new Error('GTM_AGENT_SDK_API_ORIGIN no puede llevar credenciales.');
  return url.origin;
}

function readRelease(sourceDir) {
  const release = JSON.parse(fs.readFileSync(path.join(sourceDir, 'release.json'), 'utf8'));
  if (typeof release.minAppVersion !== 'string' || !SEMVER.test(release.minAppVersion)) throw new Error('release.json: minAppVersion inválida.');
  if (!Array.isArray(release.notes) || !release.notes.length || release.notes.length > 12 ||
      !release.notes.every((note) => typeof note === 'string' && note.trim() && note.length <= 300)) {
    throw new Error('release.json: notes debe ser una lista de 1 a 12 textos de hasta 300 caracteres.');
  }
  return { minAppVersion: release.minAppVersion, notes: release.notes.map((note) => note.trim()) };
}

const sha256 = (content) => createHash('sha256').update(content).digest('hex');

/**
 * Construye el paquete en memoria. Devuelve `{ version, files: [{ name, content }], manifest, manifestJson }`;
 * `manifestJson` son los bytes exactos que se firman y se sirven.
 */
function buildSdk({ sourceDir = __dirname, apiOrigin = process.env.GTM_AGENT_SDK_API_ORIGIN ?? '' } = {}) {
  const origin = normalizeApiOrigin(apiOrigin);
  const sources = Object.fromEntries(ASSET_NAMES.map((name) => [name, fs.readFileSync(path.join(sourceDir, name), 'utf8')]));
  const version = readVersion(sources['tracking-sdk.js'], sources['tracker-qa.js']);
  const release = readRelease(sourceDir);
  const files = ASSET_NAMES.map((name) => {
    // El marcador del origen solo existe en el módulo de overlays.
    const source = name === 'tracker-qa.js' ? sources[name].split('__TRACKER_API_ORIGIN__').join(origin) : sources[name];
    const content = `/*! gtm-agent-tracking-sdk ${version} ${name} */\n${minify(source)}\n`;
    return { name, content };
  });
  const manifest = {
    schema: MANIFEST_SCHEMA,
    version,
    files: files.map(({ name, content }) => ({ name, sha256: sha256(content), bytes: Buffer.byteLength(content) })),
    minAppVersion: release.minAppVersion,
    notes: release.notes,
  };
  return { version, files, manifest, manifestJson: `${JSON.stringify(manifest, null, 2)}\n`, apiOrigin: origin };
}

/** Escribe el paquete (archivos y manifiesto) en `outDir`, reemplazando lo anterior de esa carpeta. */
function writeBundle(outDir, bundle) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const { name, content } of bundle.files) fs.writeFileSync(path.join(outDir, name), content);
  fs.writeFileSync(path.join(outDir, MANIFEST_NAME), bundle.manifestJson);
}

function main(argv) {
  const outIndex = argv.indexOf('--out');
  const out = path.resolve(outIndex === -1 ? path.join(__dirname, 'dist') : argv[outIndex + 1] ?? '');
  const bundle = buildSdk();
  writeBundle(out, bundle);
  for (const file of bundle.manifest.files) console.log(`${file.name}: ${file.bytes} bytes, sha256 ${file.sha256.slice(0, 12)}…`);
  if (!bundle.apiOrigin) {
    console.log('Los overlays de QA y de selección visual usan el Worker del espacio que sirve el SDK (ver el encabezado de sdk/build.cjs).');
  }
  console.log(`SDK ${bundle.version} escrito en ${out}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`No se pudo construir el SDK: ${error.message}`); process.exit(1); }
}

module.exports = { ASSET_NAMES, MANIFEST_NAME, MANIFEST_SCHEMA, PUBLIC_PATH, buildSdk, writeBundle, readVersion, normalizeApiOrigin, sha256 };
