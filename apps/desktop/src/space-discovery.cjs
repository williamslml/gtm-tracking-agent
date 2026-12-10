const { MARKER, PROBE_PATH, LEGACY, SPACE_RESOURCE, COUNT_ACCOUNTS_SQL, readMetaRow, ownerEmailHashMatches, parseMeta } = require('./space-meta.cjs');
const { SpaceError, assertCloudflareAccount, executeSql, isNoSuchTable, listDatabases, listRecoveries } = require('./space-project.cjs');
const { compareVersions, readBundledRelease } = require('./space-version.cjs');
const { normalizeWorkerOrigin } = require('./space-url.cjs');

/**
 * Detección de espacios de GTM Tracking Agent en una cuenta de Cloudflare, antes de crear uno nuevo.
 *
 * Reconoce solo recursos con la marca de GTM Tracking Agent (nombre `gtm-agent-<nombre>-<8 hex>` y fila
 * `gtm_agent_space_meta` en su D1) o que este equipo creó. Una base con nombre parecido y
 * sin marca ni registro local se ignora y nunca se toca.
 *
 * Resultados por espacio (`kind`):
 * - `own_complete`: ya tiene cuentas y es de esta persona (la fila lleva el hash de su
 *   correo, o el directorio de cuentas lo lista para ella). `updateState` dice si
 *   conviene actualizarlo.
 * - `own_partial`: creación interrumpida de esta persona (sin cuentas). Se retoma o se elimina.
 * - `foreign_complete`: espacio de otra persona en la misma cuenta de Cloudflare. No se toca.
 * - `foreign_partial`: creación a medias de otra persona. No se toca ni se muestra.
 *
 * Para otras personas solo se informa que existen: ni nombre ni dirección.
 */

const MAX_DATABASES = 24;
const CONCURRENCY = 3;

/**
 * `GET /gtm-agent-space` del Worker: marca, versiones y estado. `null` si no responde como GTM Tracking Agent.
 * Un servicio anterior a la versión 6 responde en la ruta con el nombre anterior del producto.
 */
function createSpaceProbe({ fetchImpl = (...args) => fetch(...args) } = {}) {
  return async function probe(workerUrl) {
    let origin;
    try { origin = normalizeWorkerOrigin(workerUrl); } catch { return null; }
    try {
      let data = null;
      for (const [path, marker] of [[PROBE_PATH, MARKER], [LEGACY.probePath, LEGACY.marker]]) {
        const response = await fetchImpl(`${origin}${path}`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
        if (!response.ok) { try { await response.body?.cancel(); } catch { /* Ya no se lee. */ } continue; }
        const text = await response.text();
        const parsed = text.length <= 4096 ? JSON.parse(text) : null;
        if (parsed?.marker === marker) { data = parsed; break; }
      }
      if (!data) return null;
      return {
        workerVersion: Number.isInteger(data.workerVersion) ? data.workerVersion : null,
        schemaVersion: Number.isInteger(data.schemaVersion) ? data.schemaVersion : null,
        appliedSchemaVersion: Number.isInteger(data.appliedSchemaVersion) ? data.appliedSchemaVersion : null,
        state: typeof data.state === 'string' ? data.state : null,
        bootstrapped: data.bootstrapped === true,
      };
    } catch { return null; }
  };
}

/** Marca de una base y cuántas cuentas tiene. `meta: null` si la base no tiene la marca de GTM Tracking Agent. */
async function inspectDatabase(runWrangler, context) {
  let meta = null;
  try { meta = parseMeta(await readMetaRow((sql) => executeSql(runWrangler, context, sql))); } catch (error) {
    if (!isNoSuchTable(error)) throw error;
  }
  let accounts = 0;
  let hasSchema = true;
  try {
    const row = (await executeSql(runWrangler, context, COUNT_ACCOUNTS_SQL))[0];
    accounts = Number(row?.members ?? 0) + Number(row?.credentials ?? 0);
  } catch (error) {
    if (!isNoSuchTable(error)) throw error;
    hasSchema = false;
  }
  return { meta, accounts, hasSchema };
}

function createSpaceDiscovery({ repoRoot, spacesRoot, runWrangler, probe = createSpaceProbe() }) {
  /**
   * `email`: correo de la persona. `listedOrigins`: direcciones de espacios donde el
   * directorio de cuentas la lista (puede ser vacío si no se pudo consultar).
   */
  async function detect({ accountId, email, listedOrigins = [] }) {
    if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)) throw new SpaceError('invalid_account');
    const base = { cwd: spacesRoot, accountId };
    await assertCloudflareAccount(runWrangler, base);
    const bundled = readBundledRelease(repoRoot);
    const listed = new Set();
    for (const origin of listedOrigins) { try { listed.add(normalizeWorkerOrigin(origin)); } catch { /* Se ignora una dirección que no es de un espacio. */ } }
    const databases = (await listDatabases(runWrangler, base)).filter((item) => SPACE_RESOURCE.test(item.name)).slice(0, MAX_DATABASES);
    const local = listRecoveries(spacesRoot).filter((item) => item.recovery.accountId === accountId && item.recovery.status !== 'deleted');

    async function classify(database) {
      const entry = local.find((item) => item.recovery.databaseName === database.name) ?? null;
      const { meta, accounts, hasSchema } = await inspectDatabase(runWrangler, { ...base, database: database.name });
      const resourceName = database.name;

      if (!meta) {
        // Sin marca: solo es de GTM Tracking Agent si este equipo la creó. El resto se ignora.
        if (!entry) return { ignored: true };
        const workerUrl = typeof entry.recovery.workerUrl === 'string' ? entry.recovery.workerUrl : null;
        if (hasSchema && accounts > 0) {
          let owned = false;
          try { owned = !!workerUrl && listed.has(normalizeWorkerOrigin(workerUrl)); } catch { /* Dirección inválida. */ }
          return owned
            ? { resourceName, kind: 'own_complete', name: String(entry.recovery.spaceName ?? '').slice(0, 80), workerUrl, local: true, legacy: true }
            : { resourceName, kind: 'foreign_complete' };
        }
        return { resourceName, kind: 'own_partial', name: String(entry.recovery.spaceName ?? '').slice(0, 80), step: entry.recovery.step ?? 'preparing', local: true };
      }

      let owner = false;
      owner = ownerEmailHashMatches(meta.ownerEmailHash, meta.spaceId, email);
      if (accounts > 0) {
        let listedForMe = false;
        try { listedForMe = !!meta.workerUrl && listed.has(normalizeWorkerOrigin(meta.workerUrl)); } catch { /* Dirección inválida. */ }
        if (!owner && !listedForMe) return { resourceName, kind: 'foreign_complete' };
        // La versión sale de la ruta pública; sin respuesta, de lo que anotó la creación.
        const remote = meta.workerUrl ? await probe(meta.workerUrl) : null;
        const workerVersion = remote?.workerVersion ?? meta.workerVersion;
        const updateState = workerVersion ? compareVersions({ bundled, remote: remote ?? { workerVersion } }) : null;
        return {
          resourceName, kind: 'own_complete', name: meta.name, workerUrl: meta.workerUrl, workerVersion, bundledVersion: bundled.workerVersion,
          updateState, outdated: updateState === 'update_available' || updateState === 'update_required', local: !!entry,
        };
      }
      if (!owner) return { resourceName, kind: 'foreign_partial' };
      return { resourceName, kind: 'own_partial', name: meta.name, step: meta.step, local: !!entry };
    }

    const results = [];
    for (let index = 0; index < databases.length; index += CONCURRENCY) {
      results.push(...await Promise.all(databases.slice(index, index + CONCURRENCY).map(classify)));
    }
    const spaces = results.filter((item) => !item.ignored);
    return {
      ok: true,
      // Del resto de las personas solo se cuenta cuántos hay.
      spaces: spaces.filter((item) => item.kind.startsWith('own_')),
      foreignComplete: spaces.filter((item) => item.kind === 'foreign_complete').length,
      foreignPartial: spaces.filter((item) => item.kind === 'foreign_partial').length,
    };
  }

  return Object.freeze({ detect });
}

module.exports = { createSpaceDiscovery, createSpaceProbe, inspectDatabase };
