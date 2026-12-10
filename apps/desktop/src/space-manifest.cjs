const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

/**
 * Manifiesto de versión del Worker (`apps/cloudflare/src/release.json`, clave `manifest`):
 * todo lo que esa versión necesita además del código, para que el actualizador cree
 * solo lo que falta en un espacio ya existente.
 *
 * - `bindings`: `d1` (siempre `DB`), `kv`, `r2`, `queues` (productores) y `vars`.
 *   Los recursos se nombran `<Worker>-<binding en minúsculas>` y se reutilizan si ya existen.
 * - `assets`: carpeta de archivos estáticos que sirve el Worker sin ejecutar su código
 *   (hoy solo `./public`, donde viven el SDK de tracking bajo `/sdk/v1/` y `_headers`;
 *   `apps/desktop/src/sdk-assets.cjs` los escribe al crear y al actualizar un espacio).
 *   `runWorkerFirst` es siempre `false`: pedir un archivo del SDK no es una invocación del Worker.
 * - `secrets`: solo nombres, nunca valores. `since` es la versión del Worker que lo
 *   exige. `lifecycle`: `permanent` (se crea una vez y no se toca más), `setup` (existe
 *   solo durante el alta; el actualizador no lo recrea). `neverRegenerate`: si falta
 *   y el espacio ya tiene cuentas, no se crea otro: cambiarlo dejaría cuentas inservibles.
 *
 * Regla: una versión que necesite un binding o secreto nuevo lo declara aquí en el
 * mismo cambio (una prueba compara el manifiesto con `wrangler.toml`).
 */

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const KINDS = ['kv', 'r2', 'queues'];
const ASSETS_DIRECTORY = './public';
const DEFAULT_MANIFEST = Object.freeze({
  bindings: { d1: ['DB'], kv: [], r2: [], queues: [], vars: {} },
  assets: { directory: ASSETS_DIRECTORY, runWorkerFirst: false },
  secrets: [
    { name: 'PASSWORD_PEPPER', since: 1, lifecycle: 'permanent', neverRegenerate: true },
    { name: 'SETUP_SECRET', since: 1, lifecycle: 'setup' },
  ],
});

class ManifestError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail; }
}

function validateManifest(value) {
  const manifest = value ?? DEFAULT_MANIFEST;
  const bindings = manifest.bindings;
  if (!bindings || typeof bindings !== 'object' || !Array.isArray(bindings.d1) || bindings.d1.length !== 1 || bindings.d1[0] !== 'DB') {
    throw new ManifestError('manifest_invalid', 'bindings.d1');
  }
  for (const kind of KINDS) {
    if (!Array.isArray(bindings[kind]) || !bindings[kind].every((item) => typeof item === 'string' && NAME.test(item))) throw new ManifestError('manifest_invalid', `bindings.${kind}`);
  }
  const vars = bindings.vars ?? {};
  if (typeof vars !== 'object' || Array.isArray(vars) || !Object.entries(vars).every(([key, item]) => NAME.test(key) && typeof item === 'string' && !/["\\\n\r]/.test(item))) {
    throw new ManifestError('manifest_invalid', 'bindings.vars');
  }
  const assets = manifest.assets ?? DEFAULT_MANIFEST.assets;
  if (!assets || typeof assets !== 'object' || assets.directory !== ASSETS_DIRECTORY || assets.runWorkerFirst !== false) {
    throw new ManifestError('manifest_invalid', 'assets');
  }
  if (!Array.isArray(manifest.secrets) || !manifest.secrets.every((secret) =>
    secret && NAME.test(secret.name) && Number.isInteger(secret.since) && secret.since >= 1 && ['permanent', 'setup'].includes(secret.lifecycle))) {
    throw new ManifestError('manifest_invalid', 'secrets');
  }
  return {
    bindings: { d1: ['DB'], kv: bindings.kv, r2: bindings.r2, queues: bindings.queues, vars },
    assets: { directory: ASSETS_DIRECTORY, runWorkerFirst: false },
    secrets: manifest.secrets,
  };
}

/** Manifiesto de la versión que trae esta instalación. */
function readReleaseManifest(repoRoot) {
  if (!repoRoot) throw new ManifestError('bundle_invalid');
  let release;
  try { release = JSON.parse(readFileSync(path.join(repoRoot, 'apps', 'cloudflare', 'src', 'release.json'), 'utf8')); } catch {
    throw new ManifestError('bundle_invalid');
  }
  return validateManifest(release?.manifest);
}

/** Nombre del recurso de un binding: `gtm-agent-x-1a2b3c4d` + `CACHE` → `gtm-agent-x-1a2b3c4d-cache`. */
const resourceNameFor = (workerName, binding) => `${workerName}-${binding.toLowerCase().replace(/_/g, '-')}`;

/**
 * `wrangler.toml` del espacio. `resources`: `{ kv: { BINDING: id }, r2: { BINDING: bucket }, queues: { BINDING: queue } }`.
 * Falta de un id de KV es un error: nunca se publica un binding sin recurso.
 */
function renderWranglerConfig({ workerName, databaseName, databaseId, compatibilityDate, manifest, resources = {}, lenient = false }) {
  const lines = [
    `name = "${workerName}"`, 'main = "src/index.ts"', `compatibility_date = "${compatibilityDate}"`, '',
    '[[d1_databases]]', 'binding = "DB"', `database_name = "${databaseName}"`, `database_id = "${databaseId}"`, 'migrations_dir = "migrations"', '',
  ];
  for (const binding of manifest.bindings.kv) {
    const id = resources.kv?.[binding];
    if (!id) { if (lenient) continue; throw new ManifestError('binding_missing', binding); }
    lines.push('[[kv_namespaces]]', `binding = "${binding}"`, `id = "${id}"`, '');
  }
  for (const binding of manifest.bindings.r2) {
    const bucket = resources.r2?.[binding] ?? resourceNameFor(workerName, binding);
    lines.push('[[r2_buckets]]', `binding = "${binding}"`, `bucket_name = "${bucket}"`, '');
  }
  for (const binding of manifest.bindings.queues) {
    const queue = resources.queues?.[binding] ?? resourceNameFor(workerName, binding);
    lines.push('[[queues.producers]]', `binding = "${binding}"`, `queue = "${queue}"`, '');
  }
  if (manifest.assets) lines.push('[assets]', `directory = "${manifest.assets.directory}"`, `run_worker_first = ${manifest.assets.runWorkerFirst ? 'true' : 'false'}`, '');
  const vars = Object.entries(manifest.bindings.vars);
  if (vars.length) lines.push('[vars]', ...vars.map(([key, value]) => `${key} = "${value}"`), '');
  lines.push('[observability]', 'enabled = true', '');
  return lines.join('\n');
}

/** Qué falta frente al estado real. `secretNames`: nombres de `wrangler secret list` (sin valores). */
function planManifest({ manifest, workerVersion, resources = {}, secretNames }) {
  const missing = { kv: [], r2: [], queues: [], secrets: [] };
  for (const binding of manifest.bindings.kv) if (!resources.kv?.[binding]) missing.kv.push(binding);
  for (const binding of manifest.bindings.r2) if (!resources.r2?.[binding]) missing.r2.push(binding);
  for (const binding of manifest.bindings.queues) if (!resources.queues?.[binding]) missing.queues.push(binding);
  const present = new Set(secretNames);
  for (const secret of manifest.secrets) {
    // El de alta existe solo mientras se crea el espacio: no se recrea al actualizar.
    if (secret.lifecycle === 'setup' || secret.since > workerVersion || present.has(secret.name)) continue;
    missing.secrets.push({ name: secret.name, neverRegenerate: secret.neverRegenerate === true });
  }
  return missing;
}

const ALREADY_EXISTS = /already exists|code: 10004|code: 11009/i;

/**
 * Crea solo lo que falta. Los secretos nuevos se generan una vez y se envían por la
 * entrada estándar de Wrangler; los valores no se devuelven ni se registran.
 * Los recursos y los secretos existentes no se leen ni se cambian.
 * `accountsExist`: el espacio ya tiene cuentas (no se crea de nuevo un secreto `neverRegenerate`).
 */
async function syncManifest({ manifest, workerName, workerVersion, resources = {}, secretNames = [], accountsExist = false, phases = ['resources', 'secrets'], runWrangler, cwd, accountId, generate = () => randomBytes(32).toString('base64url') }) {
  const plan = planManifest({ manifest, workerVersion, resources, secretNames });
  const next = { kv: { ...resources.kv }, r2: { ...resources.r2 }, queues: { ...resources.queues } };
  const created = { resources: [], secrets: [] };
  const run = (args, options = {}) => runWrangler(args, { cwd, accountId, timeoutMs: 120000, ...options });
  const fail = (code) => { throw new ManifestError(code); };

  // Antes de crear nada: un secreto protegido ausente con cuentas hechas es un estado que no se arregla solo.
  const doResources = phases.includes('resources');
  const doSecrets = phases.includes('secrets');
  if (doSecrets) for (const secret of plan.secrets) if (secret.neverRegenerate && accountsExist) fail('secret_missing_protected');

  for (const binding of doResources ? plan.kv : []) {
    const title = resourceNameFor(workerName, binding);
    let id = null;
    const listed = await run(['kv', 'namespace', 'list']);
    if (listed.code === 0) {
      try { id = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('['))).find((item) => item?.title === title)?.id ?? null; } catch { /* Se crea abajo. */ }
    }
    if (!id) {
      const result = await run(['kv', 'namespace', 'create', title]);
      if (result.code !== 0) fail('binding_create_failed');
      id = `${result.stdout}\n${result.stderr}`.match(/["']?id["']?\s*[=:]\s*["']([a-f0-9]{32})["']/i)?.[1] ?? null;
      if (!id) fail('binding_create_failed');
    }
    next.kv[binding] = id;
    created.resources.push(`kv:${binding}`);
  }
  for (const binding of doResources ? plan.r2 : []) {
    const bucket = resourceNameFor(workerName, binding);
    const result = await run(['r2', 'bucket', 'create', bucket]);
    if (result.code !== 0 && !ALREADY_EXISTS.test(`${result.stdout}${result.stderr}`)) fail('binding_create_failed');
    next.r2[binding] = bucket;
    created.resources.push(`r2:${binding}`);
  }
  for (const binding of doResources ? plan.queues : []) {
    const queue = resourceNameFor(workerName, binding);
    const result = await run(['queues', 'create', queue]);
    if (result.code !== 0 && !ALREADY_EXISTS.test(`${result.stdout}${result.stderr}`)) fail('binding_create_failed');
    next.queues[binding] = queue;
    created.resources.push(`queues:${binding}`);
  }
  for (const secret of doSecrets ? plan.secrets : []) {
    const result = await run(['secret', 'put', secret.name, '--name', workerName], { input: `${generate()}\n` });
    if (result.code !== 0) fail('secret_create_failed');
    created.secrets.push(secret.name);
  }
  return { resources: next, created };
}

module.exports = {
  ASSETS_DIRECTORY, DEFAULT_MANIFEST, ManifestError, validateManifest, readReleaseManifest, resourceNameFor, renderWranglerConfig, planManifest, syncManifest,
};
