const { createHash } = require('node:crypto');
const { mkdirSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');

/**
 * El SDK de tracking (`window.tracker`) como archivos estáticos del Worker de cada
 * espacio. Nada se publica de forma central: la creación y la actualización de un
 * espacio copian el SDK al proyecto que se despliega (`public/sdk/v1/`) y el Worker
 * lo sirve desde la cuenta de Cloudflare de quien organiza (`apps/cloudflare/wrangler.toml`,
 * `[assets]`, y `apps/cloudflare/public/_headers`).
 *
 * Fuentes posibles de un paquete (`bundle`):
 * - `bundled`: el SDK que trae esta versión de la app (`sdk/`), construido aquí mismo
 *   con `sdk/build.cjs`. Funciona sin red.
 * - `release`: una versión firmada y verificada (`sdk-update.cjs`), ya descargada.
 * Ambos tienen la misma forma: `{ version, files: [{ name, content }], manifest, manifestJson, source }`.
 *
 * El contenido nunca se ejecuta en la app: solo se escribe a disco y se publica como archivos estáticos.
 */

/** Carpeta del SDK dentro del proyecto desplegable del Worker. */
const SDK_PROJECT_DIRECTORY = ['public', 'sdk', 'v1'];
const SDK_PUBLIC_PATH = '/sdk/v1';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const SOURCES = new Set(['bundled', 'release']);

/** -1, 0 o 1; `null` si alguna no es una versión `X.Y.Z`. */
function compareSemver(a, b) {
  const left = SEMVER.exec(String(a));
  const right = SEMVER.exec(String(b));
  if (!left || !right) return null;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * SDK que trae esta versión de la app. El código de construcción es el de la propia app
 * (`sdk/build.cjs` junto a esta carpeta); lo que se construye sale de `<repoRoot>/sdk`.
 */
function loadBundledSdk(repoRoot) {
  if (!repoRoot) throw new Error('bundle_invalid');
  // eslint-disable-next-line global-require -- se carga bajo demanda: solo hace falta al crear o actualizar un espacio.
  const { buildSdk } = require(path.join(__dirname, '..', '..', '..', 'sdk', 'build.cjs'));
  const built = buildSdk({ sourceDir: path.join(repoRoot, 'sdk'), apiOrigin: process.env.GTM_AGENT_SDK_API_ORIGIN ?? '' });
  return { version: built.version, files: built.files, manifest: built.manifest, manifestJson: built.manifestJson, source: 'bundled' };
}

const sha256Hex = (content) => createHash('sha256').update(content).digest('hex');

/** SHA-256 de los bytes exactos del manifiesto que se publica. */
const manifestHash = (bundle) => sha256Hex(bundle.manifestJson);

/**
 * Escribe el paquete en `public/sdk/v1/` de un proyecto, reemplazando lo que hubiera.
 * Comprueba que cada archivo coincida con su manifiesto antes de escribir: nunca se
 * publica algo que no sea lo que el manifiesto declara.
 */
function writeSdkAssets(projectDirectory, bundle) {
  const declared = new Map(bundle.manifest.files.map((file) => [file.name, file]));
  if (declared.size !== bundle.files.length) throw new Error('sdk_bundle_invalid');
  for (const { name, content } of bundle.files) {
    const entry = declared.get(name);
    if (!entry || entry.sha256 !== sha256Hex(content) || entry.bytes !== Buffer.byteLength(content)) throw new Error('sdk_bundle_invalid');
  }
  const target = path.join(projectDirectory, ...SDK_PROJECT_DIRECTORY);
  rmSync(path.join(projectDirectory, 'public', 'sdk'), { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const { name, content } of bundle.files) writeFileSync(path.join(target, path.basename(name)), content);
  writeFileSync(path.join(target, 'sdk-manifest.json'), bundle.manifestJson);
}

/**
 * Sentencia que anota en D1 el SDK publicado (`gtm_agent_sdk_install`, migraciones 0008 y 0009). Los valores
 * se validan por su formato antes de armar el texto: no pasa nada que no sea versión, origen y hash.
 */
/** Tabla del SDK publicado en la base del espacio. */
const SDK_TABLE = 'gtm_agent_sdk_install';
/** La misma tabla en los espacios anteriores a la versión 6 (nombre anterior del producto). Solo se lee. */
const LEGACY_SDK_TABLE = 'relay_sdk_install';

function recordSdkInstallSql({ version, source, manifestSha256 }) {
  if (!SEMVER.test(version) || !SOURCES.has(source) || !/^[a-f0-9]{64}$/.test(manifestSha256)) throw new Error('sdk_bundle_invalid');
  return `INSERT INTO ${SDK_TABLE} (id, version, source, manifest_sha256, installed_at) ` +
    `VALUES (1, '${version}', '${source}', '${manifestSha256}', unixepoch()) ` +
    'ON CONFLICT(id) DO UPDATE SET version = excluded.version, source = excluded.source, ' +
    'manifest_sha256 = excluded.manifest_sha256, installed_at = excluded.installed_at';
}

/**
 * Comprueba que el Worker publicado sirve el manifiesto esperado (`/sdk/v1/sdk-manifest.json`,
 * público): mismos bytes, no solo la misma versión. Con reintentos porque un despliegue nuevo tarda en propagarse.
 * `fetchText(url) => Promise<string | null>`; sin ella usa `fetch` con tiempo y tamaño acotados.
 */
async function verifyServedSdk({ workerUrl, bundle, delays = [0, 3000, 6000, 10000], fetchText = boundedFetchText, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const url = `${new URL(workerUrl).origin}${SDK_PUBLIC_PATH}/sdk-manifest.json`;
  for (const wait of delays) {
    if (wait) await sleep(wait);
    try {
      const body = await fetchText(url);
      if (body !== null && sha256Hex(body) === manifestHash(bundle)) return true;
    } catch { /* Puede tardar en propagarse. */ }
  }
  return false;
}

async function boundedFetchText(url, { timeoutMs = 15000, maxBytes = 64 * 1024 } = {}) {
  if (new URL(url).protocol !== 'https:') return null;
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'cache-control': 'no-cache' } });
  if (!response.ok) return null;
  const buffer = Buffer.from(await response.arrayBuffer());
  return buffer.length > maxBytes ? null : buffer.toString('utf8');
}

module.exports = {
  SDK_TABLE, LEGACY_SDK_TABLE,
  SDK_PROJECT_DIRECTORY, SDK_PUBLIC_PATH, compareSemver, loadBundledSdk, manifestHash, recordSdkInstallSql, sha256Hex, verifyServedSdk, writeSdkAssets,
};
