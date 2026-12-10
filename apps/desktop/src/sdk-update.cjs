const { randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { compareSemver, loadBundledSdk } = require('./sdk-assets.cjs');
const {
  FILE_NAMES, MANIFEST_ASSET, SIGNATURE_ASSET, ReleaseError, downloadReleaseFiles, fetchLatestRelease, loadReleaseKeys, resolveSourceUrl,
  verifyFiles, verifySignedManifest,
} = require('./sdk-release.cjs');

/**
 * «Actualizar SDK»: una versión nueva del SDK de tracking, firmada y publicada como lanzamiento
 * (`sdk-vX.Y.Z`), que quien organiza el espacio despliega a su Worker con un clic. Es opcional:
 * por defecto cada espacio sirve el SDK que trae la app (funciona sin red).
 *
 * Qué hace cada paso y por qué es seguro (`docs/SECURITY.md` §29):
 * - `status`: solo lectura. Baja el manifiesto y su firma (pocos KiB), los verifica con la llave
 *   pública fijada en la app y compara versiones. No baja ningún archivo del SDK.
 * - `apply`: solo quien organiza (el Worker del espacio lo confirma con su rol), solo con la
 *   versión que la persona vio y confirmó, y solo hacia una versión más nueva que la instalada.
 *   Vuelve a pedir y verificar todo (nada de lo que mostró `status` se da por bueno), baja los
 *   archivos con tope exacto de tamaño y comprueba su SHA-256, y recién ahí delega en el
 *   actualizador de espacios (`space-update.cjs`), que respalda, publica y comprueba lo servido,
 *   con la vuelta atrás «Volver a la versión anterior».
 * - Nada de lo descargado se ejecuta en la app; se publica solo como archivos estáticos.
 * - Sin llave pública configurada o con una firma que no coincide, todo se rechaza.
 */

/** Carpeta con el último lanzamiento aprobado en este equipo (para no bajar de versión un espacio que ya lo tiene). */
const CACHE_FOLDER = 'sdk-release';

function asBundle({ manifest, manifestBytes, files }) {
  const manifestJson = manifestBytes.toString('utf8');
  if (!Buffer.from(manifestJson, 'utf8').equals(manifestBytes)) throw new ReleaseError('release_manifest_invalid');
  return { version: manifest.version, files, manifest, manifestJson, source: 'release' };
}

function createSdkReleaseCache({ dataDirectory, keys }) {
  const folder = path.join(dataDirectory, CACHE_FOLDER);
  return Object.freeze({
    /** Guarda el lanzamiento (ya verificado) reemplazando el anterior. */
    save({ bundle, signatureBytes }) {
      const temporary = `${folder}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        mkdirSync(temporary, { recursive: true });
        for (const { name, content } of bundle.files) writeFileSync(path.join(temporary, name), content);
        writeFileSync(path.join(temporary, MANIFEST_ASSET), bundle.manifestJson);
        writeFileSync(path.join(temporary, SIGNATURE_ASSET), signatureBytes);
        rmSync(folder, { recursive: true, force: true });
        renameSync(temporary, folder);
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
    /** El lanzamiento guardado, verificado de nuevo desde el disco (firma y hashes); `null` si no hay o no verifica. */
    load() {
      try {
        const manifestBytes = readFileSync(path.join(folder, MANIFEST_ASSET));
        const signatureBytes = readFileSync(path.join(folder, SIGNATURE_ASSET));
        const { manifest } = verifySignedManifest({ manifestBytes, signatureBytes, keys: keys() });
        const contents = new Map(FILE_NAMES.map((name) => [name, readFileSync(path.join(folder, name))]));
        return asBundle({ manifest, manifestBytes, files: verifyFiles(manifest, contents) });
      } catch {
        return null;
      }
    },
  });
}

/**
 * `updater`: el de `space-update.cjs` (que recibe `cache` como `sdkSource.loadCached`, por eso la memoria
 * de lanzamientos se crea antes con `createSdkReleaseCache`). `appVersion`: versión de la app (para `minAppVersion`).
 * `loadKeys`/`fetchImpl`/`sourceUrl` son inyectables para las pruebas (sin red).
 */
function createSdkUpdater({
  updater, cache, repoRoot, appVersion, fetchImpl = fetch, loadKeys = () => loadReleaseKeys(), sourceUrl = () => resolveSourceUrl(),
}) {
  const running = new Set();

  async function latest() {
    return fetchLatestRelease({ sourceUrl: sourceUrl(), fetchImpl, keys: loadKeys() });
  }

  function summarize(release) {
    return { version: release.manifest.version, notes: release.manifest.notes, minAppVersion: release.manifest.minAppVersion };
  }

  /** Versión del SDK de esta app y del lanzamiento más nuevo, frente a lo que sirve el espacio. */
  async function status(accountId, key) {
    const check = await updater.check(accountId, key);
    if (!check.ok) return { ok: false, error: check.error };
    const bundledVersion = loadBundledSdk(repoRoot).version;
    const installedVersion = check.sdkVersion ?? null;
    const base = { ok: true, role: check.role, owner: check.owner, installedVersion, bundledVersion, workerState: check.state };
    let release;
    try { release = summarize(await latest()); } catch (error) {
      return { ...base, state: 'error', release: null, error: error instanceof ReleaseError ? error.code : 'release_unreachable', canUpdate: false, reason: null };
    }
    const current = installedVersion ?? bundledVersion;
    if (compareSemver(release.version, current) !== 1) return { ...base, state: 'up_to_date', release, canUpdate: false, reason: null };
    const reason = compareSemver(appVersion, release.minAppVersion) === -1 ? 'app_update_required'
      : check.role !== 'owner' ? 'owner_must_update'
        : check.state !== 'current' ? 'space_not_current' : null;
    return { ...base, state: 'update_available', release, canUpdate: reason === null, reason };
  }

  /** Despliega el lanzamiento que la persona confirmó (`version`). Solo quien organiza. */
  async function apply(accountId, key, { version, ownerEmail }) {
    if (typeof version !== 'string' || compareSemver(version, version) !== 0) return { ok: false, error: 'invalid_request' };
    const lock = `${accountId}:${key}`;
    if (running.has(lock)) return { ok: false, error: 'update_in_progress' };
    running.add(lock);
    try {
      const space = updater.spaceFor(accountId, key);
      if (space.role !== 'owner') return { ok: false, error: 'owner_required' };
      // Antes de bajar nada: el rol y la versión que informa el propio Worker del espacio, no lo que recuerde la interfaz.
      const check = await updater.check(accountId, key);
      if (!check.ok) return { ok: false, error: check.error };
      if (check.role !== 'owner') return { ok: false, error: 'owner_required' };
      if (check.state !== 'current') return { ok: false, error: 'space_not_current' };
      // Nunca se baja de versión ni se vuelve a publicar la misma: «Volver a la versión anterior» es el único camino atrás.
      if (compareSemver(version, check.sdkVersion ?? loadBundledSdk(repoRoot).version) !== 1) return { ok: false, error: 'sdk_not_newer' };
      const release = await latest();
      // Si salió otra versión después de mostrar las notas, la persona tiene que ver las nuevas antes de confirmar.
      if (release.manifest.version !== version) return { ok: false, error: 'release_changed' };
      if (compareSemver(appVersion, release.manifest.minAppVersion) === -1) return { ok: false, error: 'app_update_required' };
      const files = await downloadReleaseFiles(release, { fetchImpl });
      const bundle = asBundle({ manifest: release.manifest, manifestBytes: release.manifestBytes, files });
      const result = await updater.update(accountId, key, { ownerEmail, sdk: bundle });
      if (result.ok && result.updated && result.verified) {
        // Solo un lanzamiento ya publicado y comprobado queda guardado (para no bajar de versión otro Worker del mismo espacio).
        try { cache.save({ bundle, signatureBytes: release.signatureBytes }); } catch { /* No es necesario para que lo publicado funcione. */ }
      }
      return result.ok ? { ...result, sdkVersion: bundle.version } : result;
    } catch (error) {
      return { ok: false, error: error instanceof ReleaseError ? error.code : 'sdk_update_failed' };
    } finally {
      running.delete(lock);
    }
  }

  return Object.freeze({ status, apply });
}

module.exports = { createSdkUpdater, createSdkReleaseCache, CACHE_FOLDER };
