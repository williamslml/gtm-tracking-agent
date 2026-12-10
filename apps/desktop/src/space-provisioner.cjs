const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { randomBytes, randomUUID } = require('node:crypto');
const path = require('node:path');
const {
  DATABASE_ID, SPACE_ID, SPACE_RESOURCE, COUNT_ACCOUNTS_SQL, readMetaRow, insertMetaSql, ownerEmailHash, ownerEmailHashMatches, parseMeta, stepIndex, updateMetaSql,
} = require('./space-meta.cjs');
const { ManifestError, readReleaseManifest, renderWranglerConfig, syncManifest } = require('./space-manifest.cjs');
const {
  SpaceError, assertCloudflareAccount, copyProject, executeSql, isNoSuchTable, listDatabases, listRecoveries, listSecretNames,
  readCompatibilityDate, writeRecovery,
} = require('./space-project.cjs');
const { readBundledRelease } = require('./space-version.cjs');
const { loadBundledSdk, manifestHash, recordSdkInstallSql, verifyServedSdk } = require('./sdk-assets.cjs');

/**
 * Creación de un espacio (Worker + D1) en la cuenta de Cloudflare de quien organiza.
 * Reanudable en cualquier paso: cada paso es seguro de repetir y el estado se guarda
 * en `recovery.json` (este equipo) y en `gtm_agent_space_meta` (la base del espacio).
 *
 * Pasos: base D1 → migraciones → marca → Worker → secretos → listo para el alta.
 * - La base se reutiliza si ya existe; `d1 migrations apply` corre cada migración una vez.
 * - Publicar de nuevo es seguro y deja siempre la última versión de Worker y esquema.
 * - El Worker sirve el SDK de tracking desde su propia cuenta (`public/sdk/v1/`, el que trae
 *   esta versión de la app). Tras publicar se comprueba que lo sirve y se anota su versión en D1.
 * - `SETUP_SECRET` se crea solo mientras el espacio no tiene cuentas. Un secreto que
 *   ya existe (`PASSWORD_PEPPER` incluido) no se lee ni se reemplaza nunca.
 * - Antes de retomar se comprueba de quién es: la marca de la base guarda un hash del
 *   correo de quien organiza; sin marca, solo se retoma lo que este equipo creó.
 * Los secretos viajan por la entrada de Wrangler y no se registran.
 */

const NAME_ATTEMPTS = 5;

function slugFor(name) {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/g, '') || 'espacio';
}

function validateInput(input) {
  if (!input || typeof input.name !== 'string' || input.name.trim().length < 1 || input.name.trim().length > 80) throw new SpaceError('invalid_name');
  if (typeof input.accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(input.accountId)) throw new SpaceError('invalid_account');
  // El correo llega solo por la entrada privada del proceso y solo se usa para calcular el hash de la marca.
  if (typeof input.ownerEmail !== 'string' || input.ownerEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.ownerEmail)) throw new SpaceError('invalid_request');
  const resume = input.resume?.resourceName;
  if (resume !== undefined && (typeof resume !== 'string' || !SPACE_RESOURCE.test(resume))) throw new SpaceError('invalid_request');
  return { name: input.name.trim(), accountId: input.accountId, ownerEmail: input.ownerEmail.trim().toLowerCase(), resume };
}

/** Marca de la base, o `null` si todavía no la tiene (sin tabla o sin fila). */
async function readMeta(runWrangler, context) {
  try { return parseMeta(await readMetaRow((sql) => executeSql(runWrangler, context, sql))); } catch (error) {
    if (isNoSuchTable(error)) return null;
    throw error;
  }
}

/** Personas con cuenta en el espacio. Sin las tablas todavía, cero. */
async function countAccounts(runWrangler, context) {
  try {
    const row = (await executeSql(runWrangler, context, COUNT_ACCOUNTS_SQL))[0];
    return Number(row?.members ?? 0) + Number(row?.credentials ?? 0);
  } catch (error) {
    if (isNoSuchTable(error)) return 0;
    throw error;
  }
}

async function provisionSpace({
  input: rawInput, repoRoot, spacesRoot, runWrangler, generateSecret = () => randomBytes(32).toString('base64url'),
  randomSalt = () => randomBytes(4).toString('hex'), newSpaceId = () => randomUUID(),
  // `({ workerUrl, bundle }) => Promise<boolean>`: el Worker publicado sirve el SDK esperado. Las pruebas la reemplazan (sin red).
  verifySdk = ({ workerUrl, bundle }) => verifyServedSdk({ workerUrl, bundle }),
}) {
  const input = validateInput(rawInput);
  if (!repoRoot) throw new SpaceError('bundle_invalid');
  const bundled = readBundledRelease(repoRoot);
  const manifest = readReleaseManifest(repoRoot);
  const compatibilityDate = readCompatibilityDate(repoRoot);
  let sdk;
  try { sdk = loadBundledSdk(repoRoot); } catch { throw new SpaceError('bundle_invalid'); }
  mkdirSync(spacesRoot, { recursive: true });
  const base = { cwd: spacesRoot, accountId: input.accountId };

  await assertCloudflareAccount(runWrangler, base);
  const databases = await listDatabases(runWrangler, base);

  // 1. Qué espacio es: uno que se retoma o uno nuevo.
  let entry = null;
  let resourceName;
  let spaceId = null;
  if (input.resume) {
    resourceName = input.resume;
    entry = listRecoveries(spacesRoot).find((item) => item.recovery.accountId === input.accountId &&
      item.recovery.databaseName === resourceName && item.recovery.status !== 'deleted') ?? null;
    const existing = databases.find((item) => item.name === resourceName);
    if (!existing && !entry) throw new SpaceError('resume_not_found');
    if (existing) {
      const meta = await readMeta(runWrangler, { ...base, database: resourceName });
      // De quién es: la marca manda; sin ella, solo lo que este equipo creó.
      if (meta) {
        if (!ownerEmailHashMatches(meta.ownerEmailHash, meta.spaceId, input.ownerEmail)) throw new SpaceError('not_yours');
        spaceId = meta.spaceId;
      } else if (!entry) throw new SpaceError('not_yours');
      if (await countAccounts(runWrangler, { ...base, database: resourceName }) > 0) throw new SpaceError('space_already_ready');
    }
    spaceId = spaceId ?? (entry?.recovery.spaceId && SPACE_ID.test(entry.recovery.spaceId) ? entry.recovery.spaceId : newSpaceId());
    if (entry?.recovery.ownerEmailHash && !ownerEmailHashMatches(entry.recovery.ownerEmailHash, spaceId, input.ownerEmail)) throw new SpaceError('not_yours');
  } else {
    spaceId = newSpaceId();
    const taken = new Set(databases.map((item) => item.name));
    const slug = slugFor(input.name);
    for (let attempt = 0; attempt < NAME_ATTEMPTS && !resourceName; attempt += 1) {
      const candidate = `gtm-agent-${slug}-${randomSalt()}`;
      if (taken.has(candidate)) continue;
      // Un Worker con ese nombre sin base (o de otra persona) tampoco se pisa.
      const worker = await runWrangler(['deployments', 'list', '--name', candidate, '--json'], { ...base, timeoutMs: 60000 });
      if (worker.code === 0) continue;
      resourceName = candidate;
    }
    if (!resourceName) throw new SpaceError('name_collision');
  }
  if (!SPACE_RESOURCE.test(resourceName)) throw new SpaceError('invalid_name');

  // 2. Carpeta de trabajo y registro de recuperación.
  const ownerHash = ownerEmailHash(spaceId, input.ownerEmail);
  const salt = resourceName.slice(-8);
  const work = entry?.folder ?? mkdtempSync(path.join(spacesRoot, `${salt}-`));
  const workId = path.basename(work);
  const project = path.join(work, 'worker');
  let recovery = {
    version: 1, spaceName: input.name, accountId: input.accountId, workerName: resourceName, databaseName: resourceName,
    ...(entry?.recovery ?? {}), spaceId, ownerEmailHash: ownerHash, status: 'preparing', step: entry?.recovery.step ?? 'preparing',
  };
  const save = (changes) => { recovery = { ...recovery, ...changes }; writeRecovery(work, recovery); };
  save({});
  copyProject({ repoRoot, project, sdk });
  const toml = () => renderWranglerConfig({
    workerName: resourceName, databaseName: resourceName, databaseId: recovery.databaseId ?? '00000000-0000-4000-8000-000000000000',
    compatibilityDate, manifest, resources: recovery.resources ?? {},
  });
  writeFileSync(path.join(project, 'wrangler.toml'), `name = "${resourceName}"\nmain = "src/index.ts"\ncompatibility_date = "${compatibilityDate}"\n`, 'utf8');

  const context = { cwd: project, accountId: input.accountId };
  const dbContext = { ...context, database: resourceName };
  let metaReady = false;
  const versions = { workerVersion: bundled.workerVersion, schemaVersion: bundled.schemaVersion };
  /** Confirma un paso: queda en este equipo y, desde que existe la marca, también en la base. */
  async function confirm(step, extra = {}) {
    if (metaReady) await executeSql(runWrangler, dbContext, updateMetaSql({ step, ...versions, ...(extra.workerUrl ? { workerUrl: extra.workerUrl } : {}) }));
    save({ ...extra, step, status: step === 'bootstrap_pending' ? 'bootstrap_pending' : 'creating', ...versions });
  }
  const run = async (args, options = {}) => {
    const result = await runWrangler(args, { ...context, ...options });
    if (result.code !== 0) throw new SpaceError('cloudflare_failed', result.stderr || result.stdout);
    return result;
  };

  let resourcesTouched = false;
  try {
    // 3. Base D1: se reutiliza si existe.
    let database = databases.find((item) => item.name === resourceName);
    if (!database) {
      save({ status: 'creating' });
      resourcesTouched = true;
      const created = await run(['d1', 'create', resourceName]);
      const id = `${created.stdout}\n${created.stderr}`.match(/database_id["']?\s*[=:]\s*["']([a-f0-9-]{20,})["']/i)?.[1];
      database = id ? { uuid: id, name: resourceName } : (await listDatabases(runWrangler, base)).find((item) => item.name === resourceName);
      if (!database) throw new SpaceError('database_not_confirmed');
    }
    resourcesTouched = true;
    if (!DATABASE_ID.test(database.uuid)) throw new SpaceError('database_not_confirmed');
    await confirm('database_created', { databaseId: database.uuid });

    // 4. Migraciones y recursos adicionales del manifiesto.
    const synced = await syncManifest({
      manifest, workerName: resourceName, workerVersion: bundled.workerVersion, resources: recovery.resources ?? {}, phases: ['resources'],
      runWrangler, cwd: project, accountId: input.accountId,
    });
    save({ resources: synced.resources });
    writeFileSync(path.join(project, 'wrangler.toml'), toml(), 'utf8');
    await run(['d1', 'migrations', 'apply', resourceName, '--remote', '--force']);
    await confirm('migrations_applied');

    // 5. Marca de GTM Tracking Agent: el dueño y el identificador ya guardados no se cambian.
    await executeSql(runWrangler, dbContext, insertMetaSql({
      spaceId, ownerHash, name: recovery.spaceName, workerName: resourceName, ...versions,
    }));
    const meta = await readMeta(runWrangler, dbContext);
    if (!meta || !ownerEmailHashMatches(meta.ownerEmailHash, spaceId, input.ownerEmail)) throw new SpaceError('not_yours');
    metaReady = true;
    if (await countAccounts(runWrangler, dbContext) > 0) throw new SpaceError('space_already_ready');
    await confirm('meta_written');

    // 6. Worker: publicar de nuevo es seguro y deja la última versión.
    const deployed = await run(['deploy'], { timeoutMs: 5 * 60_000 });
    const workerUrl = `${deployed.stdout}\n${deployed.stderr}`.match(/https:\/\/(?:[a-z0-9-]+\.)+workers\.dev/i)?.[0] ?? meta.workerUrl ?? recovery.workerUrl;
    if (!workerUrl) throw new SpaceError('worker_url_unknown');
    await confirm('worker_deployed', { workerUrl });
    // El SDK que sirve este Worker: se comprueba que está publicado y recién ahí se anota su versión.
    if (!(await verifySdk({ workerUrl, bundle: sdk }))) throw new SpaceError('sdk_not_served');
    await executeSql(runWrangler, dbContext, recordSdkInstallSql({ version: sdk.version, source: 'bundled', manifestSha256: manifestHash(sdk) }));

    // 7. Secretos: los que ya existen no se tocan. El de alta solo mientras no haya cuentas.
    const secretNames = await listSecretNames(runWrangler, { ...context, workerName: resourceName });
    await syncManifest({
      manifest, workerName: resourceName, workerVersion: bundled.workerVersion, resources: recovery.resources ?? {}, secretNames,
      accountsExist: false, phases: ['secrets'], runWrangler, cwd: project, accountId: input.accountId, generate: generateSecret,
    });
    if (await countAccounts(runWrangler, dbContext) > 0) throw new SpaceError('space_already_ready');
    const setupSecret = generateSecret();
    await run(['secret', 'put', 'SETUP_SECRET', '--name', resourceName], { input: `${setupSecret}\n` });
    await confirm('secrets_set');
    await confirm('bootstrap_pending');
    return { workerUrl, setupSecret, workId, resourceName };
  } catch (error) {
    // Con recursos creados, se deja constancia para retomar o eliminar.
    const failure = error instanceof SpaceError ? error
      : error instanceof ManifestError ? new SpaceError(error.code, error.detail)
        : new SpaceError('cloudflare_failed', error instanceof Error ? error.message : String(error));
    const refused = ['not_yours', 'space_already_ready'].includes(failure.code);
    if (resourcesTouched && !refused) {
      try { save({ interruptedFrom: recovery.step, status: 'interrupted' }); } catch { /* Sin carpeta no hay dónde anotar. */ }
      failure.interrupted = true;
    }
    throw failure;
  }
}

module.exports = { provisionSpace, slugFor, readMeta, countAccounts, stepIndex };
