const { createPublicKey, verify } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { compareSemver, sha256Hex } = require('./sdk-assets.cjs');

/**
 * Lanzamientos firmados del SDK de tracking: descarga y verificación. No ejecuta nada de lo
 * que baja (el SDK solo se publica como archivos estáticos en el Worker del espacio) y no
 * toca Cloudflare: eso lo hace `space-update.cjs` con el paquete ya verificado.
 *
 * Confianza (ver `docs/SECURITY.md` §29):
 * - El manifiesto (`sdk-manifest.json`) lo firma el flujo de lanzamiento con Ed25519
 *   (`.github/workflows/release-sdk.yml`, secreto `SDK_SIGNING_KEY`). La firma cubre los bytes
 *   exactos que se descargan; no se vuelve a serializar nada antes de verificar.
 * - Las llaves públicas aceptadas están en la app (`sdk-release-key.json`), con un id cada una
 *   para poder rotarlas. Una firma de otra llave, de una llave que no está o rota, se rechaza.
 * - Cada archivo se comprueba contra el SHA-256 y el tamaño del manifiesto firmado.
 * - Solo HTTPS, con tope de tamaño y de tiempo por pedido y un conjunto cerrado de hosts
 *   (también en cada redirección). Lo que diga la lista de lanzamientos sobre dónde bajar
 *   algo nunca se sigue fuera de ese conjunto.
 * Cualquier falla cierra el flujo (no se publica nada); no hay modo «sin verificar».
 */

// El repositorio de la app es público: sus lanzamientos se leen sin token.
const DEFAULT_RELEASES_URL = 'https://api.github.com/repos/williamslml/gtm-tracking-agent/releases?per_page=30';
/** Hosts de descarga de GitHub Releases (el host de la lista se agrega aparte). */
const GITHUB_DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
const MANIFEST_ASSET = 'sdk-manifest.json';
const SIGNATURE_ASSET = 'sdk-manifest.sig.json';
const FILE_NAMES = Object.freeze(['tracking-sdk.js', 'tracker-qa.js']);
const TAG = /^sdk-v(\d+\.\d+\.\d+)$/;
const KEY_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const LIMITS = Object.freeze({ listBytes: 512 * 1024, manifestBytes: 64 * 1024, signatureBytes: 4 * 1024, fileBytes: 512 * 1024, timeoutMs: 20_000, redirects: 3 });

class ReleaseError extends Error {
  constructor(code, detail) { super(code); this.name = 'ReleaseError'; this.code = code; this.detail = detail; }
}

/** Llaves públicas Ed25519 aceptadas. Sin ninguna, no hay actualización posible (falla cerrada). */
function loadReleaseKeys(file = path.join(__dirname, 'sdk-release-key.json')) {
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new ReleaseError('release_keys_invalid'); }
  if (!parsed || parsed.algorithm !== 'ed25519' || !Array.isArray(parsed.keys)) throw new ReleaseError('release_keys_invalid');
  const keys = parsed.keys.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !KEY_ID.test(entry.id) || typeof entry.publicKey !== 'string') throw new ReleaseError('release_keys_invalid');
    const raw = Buffer.from(entry.publicKey, 'base64');
    if (raw.length !== 32) throw new ReleaseError('release_keys_invalid');
    try { return { id: entry.id, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' }) }; } catch { throw new ReleaseError('release_keys_invalid'); }
  });
  if (new Set(keys.map((item) => item.id)).size !== keys.length) throw new ReleaseError('release_keys_invalid');
  return keys;
}

/** Dirección de la lista de lanzamientos: la de la app o la que se configure (`GTM_AGENT_SDK_RELEASES_URL`). Siempre HTTPS. */
function resolveSourceUrl(configured = process.env.GTM_AGENT_SDK_RELEASES_URL) {
  const value = typeof configured === 'string' && configured.trim() ? configured.trim() : DEFAULT_RELEASES_URL;
  let url;
  try { url = new URL(value); } catch { throw new ReleaseError('release_source_invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new ReleaseError('release_source_invalid');
  return url;
}

/** Lectura con tope de bytes y de tiempo; sigue pocas redirecciones, todas HTTPS y a hosts permitidos. */
async function boundedGet(rawUrl, { fetchImpl = fetch, maxBytes, allowedHosts, timeoutMs = LIMITS.timeoutMs, accept = '*/*' }) {
  let current = rawUrl;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop <= LIMITS.redirects; hop += 1) {
    let url;
    try { url = new URL(current); } catch { throw new ReleaseError('release_url_rejected'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowedHosts.has(url.hostname.toLowerCase())) throw new ReleaseError('release_url_rejected');
    let response;
    try {
      // Sin credenciales ni cookies: la descarga es pública y no lleva ningún dato de la persona.
      response = await fetchImpl(url.toString(), { redirect: 'manual', signal, credentials: 'omit', headers: { accept, 'user-agent': 'GTM Tracking Agent-Desktop-SDK-Update' } });
    } catch (error) {
      throw new ReleaseError(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'release_timeout' : 'release_unreachable');
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new ReleaseError('release_unreachable');
      current = new URL(location, url).toString();
      try { await response.body?.cancel(); } catch { /* Ya no se lee. */ }
      continue;
    }
    if (!response.ok) throw new ReleaseError(response.status === 404 ? 'release_not_found' : 'release_unreachable', String(response.status));
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) { try { await response.body?.cancel(); } catch { /* Ya no se lee. */ } throw new ReleaseError('release_too_large'); }
    try {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new ReleaseError('release_too_large'); }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (error instanceof ReleaseError) throw error;
      throw new ReleaseError(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'release_timeout' : 'release_unreachable');
    }
  }
  throw new ReleaseError('release_url_rejected');
}

/** Lanzamientos publicados del SDK (`sdk-vX.Y.Z`, sin borradores ni pre-lanzamientos), del más nuevo al más viejo. */
function parseReleaseList(buffer) {
  let list;
  try { list = JSON.parse(buffer.toString('utf8')); } catch { throw new ReleaseError('release_invalid'); }
  if (!Array.isArray(list)) throw new ReleaseError('release_invalid');
  const found = [];
  for (const item of list) {
    const match = typeof item?.tag_name === 'string' ? TAG.exec(item.tag_name) : null;
    if (!match || item.draft === true || item.prerelease === true || !Array.isArray(item.assets)) continue;
    const assets = new Map();
    for (const asset of item.assets) if (typeof asset?.name === 'string' && typeof asset.browser_download_url === 'string') assets.set(asset.name, asset.browser_download_url);
    found.push({ tag: item.tag_name, version: match[1], assets });
  }
  return found.sort((a, b) => compareSemver(b.version, a.version));
}

/**
 * Verifica la firma sobre los bytes exactos del manifiesto y lo interpreta de forma estricta.
 * Devuelve `{ manifest, keyId }`; lanza `ReleaseError` ante cualquier diferencia.
 */
function verifySignedManifest({ manifestBytes, signatureBytes, keys, expectedVersion }) {
  let signature;
  try { signature = JSON.parse(signatureBytes.toString('utf8')); } catch { throw new ReleaseError('release_signature_invalid'); }
  if (!signature || signature.algorithm !== 'ed25519' || typeof signature.keyId !== 'string' || typeof signature.signature !== 'string' ||
      Object.keys(signature).some((name) => !['algorithm', 'keyId', 'signature'].includes(name))) throw new ReleaseError('release_signature_invalid');
  if (!keys.length) throw new ReleaseError('release_keys_missing');
  const trusted = keys.find((item) => item.id === signature.keyId);
  if (!trusted) throw new ReleaseError('release_untrusted_key');
  const raw = Buffer.from(signature.signature, 'base64');
  if (raw.length !== 64 || !verify(null, manifestBytes, trusted.key, raw)) throw new ReleaseError('release_signature_invalid');

  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new ReleaseError('release_manifest_invalid'); }
  const allowed = ['schema', 'version', 'files', 'minAppVersion', 'notes'];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || Object.keys(manifest).some((name) => !allowed.includes(name)) ||
      manifest.schema !== 1 || typeof manifest.version !== 'string' || compareSemver(manifest.version, manifest.version) !== 0 ||
      typeof manifest.minAppVersion !== 'string' || compareSemver(manifest.minAppVersion, manifest.minAppVersion) !== 0 ||
      !Array.isArray(manifest.notes) || manifest.notes.length < 1 || manifest.notes.length > 12 ||
      !manifest.notes.every((note) => typeof note === 'string' && note.trim() && note.length <= 300) ||
      !Array.isArray(manifest.files) || manifest.files.length !== FILE_NAMES.length) throw new ReleaseError('release_manifest_invalid');
  const names = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file !== 'object' || Object.keys(file).some((name) => !['name', 'sha256', 'bytes'].includes(name)) ||
        !FILE_NAMES.includes(file.name) || names.has(file.name) || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isInteger(file.bytes) || file.bytes < 1 || file.bytes > LIMITS.fileBytes) throw new ReleaseError('release_manifest_invalid');
    names.add(file.name);
  }
  // El manifiesto firmado tiene que ser el del lanzamiento que se pidió: no se acepta otro (por ejemplo, uno viejo).
  if (expectedVersion && manifest.version !== expectedVersion) throw new ReleaseError('release_manifest_invalid');
  return { manifest, keyId: trusted.id };
}

/** Cada archivo contra el SHA-256 y el tamaño que declara el manifiesto firmado, y la marca de versión de su primera línea. */
function verifyFiles(manifest, contents) {
  return manifest.files.map((entry) => {
    const content = contents.get(entry.name);
    if (!Buffer.isBuffer(content) || content.length !== entry.bytes || sha256Hex(content) !== entry.sha256) throw new ReleaseError('release_file_mismatch');
    const text = content.toString('utf8');
    // `relay-tracking-sdk`: encabezado de los lanzamientos anteriores al cambio de nombre del producto.
    const banner = (product) => `/*! ${product} ${manifest.version} ${entry.name} */\n`;
    if (!text.startsWith(banner('gtm-agent-tracking-sdk')) && !text.startsWith(banner('relay-tracking-sdk'))) throw new ReleaseError('release_file_mismatch');
    return { name: entry.name, content: text };
  });
}

/**
 * Último lanzamiento publicado y verificado (solo manifiesto y firma, sin los archivos).
 * `appVersion`: versión de la app, para `minAppVersion`.
 */
async function fetchLatestRelease({ sourceUrl = resolveSourceUrl(), fetchImpl = fetch, keys }) {
  const allowedHosts = new Set([sourceUrl.hostname.toLowerCase(), ...GITHUB_DOWNLOAD_HOSTS]);
  const list = parseReleaseList(await boundedGet(sourceUrl.toString(), { fetchImpl, maxBytes: LIMITS.listBytes, allowedHosts, accept: 'application/vnd.github+json' }));
  // Se prueba del más nuevo al más viejo: uno publicado a medias (sin firma) no esconde los anteriores.
  const failures = [];
  for (const candidate of list) {
    const manifestUrl = candidate.assets.get(MANIFEST_ASSET);
    const signatureUrl = candidate.assets.get(SIGNATURE_ASSET);
    if (!manifestUrl || !signatureUrl) { failures.push('release_incomplete'); continue; }
    const manifestBytes = await boundedGet(manifestUrl, { fetchImpl, maxBytes: LIMITS.manifestBytes, allowedHosts });
    const signatureBytes = await boundedGet(signatureUrl, { fetchImpl, maxBytes: LIMITS.signatureBytes, allowedHosts });
    const verified = verifySignedManifest({ manifestBytes, signatureBytes, keys, expectedVersion: candidate.version });
    return { ...verified, manifestBytes, signatureBytes, assets: candidate.assets, allowedHosts, tag: candidate.tag };
  }
  throw new ReleaseError(failures.length ? 'release_incomplete' : 'release_none');
}

/** Baja y verifica los archivos de un lanzamiento ya verificado (`release` es lo que devuelve `fetchLatestRelease`). */
async function downloadReleaseFiles(release, { fetchImpl = fetch } = {}) {
  const contents = new Map();
  for (const entry of release.manifest.files) {
    const url = release.assets.get(entry.name);
    if (!url) throw new ReleaseError('release_incomplete');
    contents.set(entry.name, await boundedGet(url, { fetchImpl, maxBytes: Math.min(entry.bytes, LIMITS.fileBytes), allowedHosts: release.allowedHosts, accept: 'application/javascript, */*' }));
  }
  return verifyFiles(release.manifest, contents);
}

module.exports = {
  DEFAULT_RELEASES_URL, FILE_NAMES, LIMITS, MANIFEST_ASSET, SIGNATURE_ASSET, ReleaseError,
  boundedGet, downloadReleaseFiles, fetchLatestRelease, loadReleaseKeys, parseReleaseList, resolveSourceUrl, verifyFiles, verifySignedManifest,
};
