const { createHash } = require('node:crypto');

/**
 * Marca de un espacio de GTM Tracking Agent (tabla `gtm_agent_space_meta` de su D1, migraciones
 * `0007_space_meta` y `0009_rename_tables`) y sus consultas. Lógica pura: no habla con Cloudflare.
 *
 * La marca se escribe al crear el espacio y sirve para reconocer, sin adivinar por
 * el nombre, qué recursos de una cuenta de Cloudflare son de GTM Tracking Agent, de quién son
 * y hasta qué paso llegó su creación. No guarda secretos ni el correo en claro.
 */

const MARKER = 'gtm-agent-space';
/** Ruta pública que identifica al servicio del espacio. */
const PROBE_PATH = '/gtm-agent-space';
/**
 * Nombres de los espacios anteriores a la versión 6 del servicio, con el nombre anterior del producto.
 * Solo se leen para reconocer y actualizar esos espacios; nada nuevo se escribe con ellos.
 */
const LEGACY = Object.freeze({ marker: 'relay-space', probePath: '/relay-space', metaTable: 'relay_space_meta', ownerLabel: 'relay-owner-v1' });
const OWNER_LABEL = 'gtm-agent-owner-v1';
const PROTOCOL = 1;
/** `gtm-agent-<nombre>-<8 hex>`: así nombra la creación el Worker y la base. */
// `relay-` es el prefijo de los espacios creados con el nombre anterior.
const SPACE_RESOURCE = /^(?:gtm-agent|relay)-[a-z0-9-]{1,32}-[a-f0-9]{8}$/;
const SPACE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const OWNER_HASH = /^[a-f0-9]{64}$/;
const DATABASE_ID = /^[a-f0-9-]{20,64}$/i;

/** Pasos de la creación, en orden. Cada uno es seguro de repetir. */
const STEPS = Object.freeze([
  'preparing', 'database_created', 'migrations_applied', 'meta_written', 'worker_deployed', 'secrets_set', 'bootstrap_pending',
]);
const stepIndex = (step) => STEPS.indexOf(step);

/** Estado que guarda la marca para cada paso. El alta del organizador lo pasa a `ready` (se deduce de `members`). */
const stateForStep = (step) => (step === 'bootstrap_pending' ? 'awaiting_setup' : 'creating');

/** SHA-256 de `gtm-agent-owner-v1:<spaceId>:<correo>`: la sal es el identificador del espacio, así no se compara entre espacios. */
function ownerEmailHash(spaceId, email, label = OWNER_LABEL) {
  if (!SPACE_ID.test(spaceId) || typeof email !== 'string' || !email.trim()) throw new Error('Datos de la marca inválidos.');
  return createHash('sha256').update(`${label}:${spaceId}:${email.trim().toLowerCase()}`, 'utf8').digest('hex');
}

/** ¿El hash guardado es de ese correo? Acepta también el de los espacios creados con el nombre anterior. */
function ownerEmailHashMatches(hash, spaceId, email) {
  try {
    return hash === ownerEmailHash(spaceId, email) || hash === ownerEmailHash(spaceId, email, LEGACY.ownerLabel);
  } catch {
    return false;
  }
}

/** Literal SQL de texto. Solo para valores ya validados (no hay parámetros en `d1 execute --command`). */
function sqlText(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('Valor no permitido en la marca.');
  return `'${value.replace(/'/g, "''")}'`;
}
const sqlInt = (value) => {
  if (!Number.isInteger(value) || value < 0 || value > 1e9) throw new Error('Valor no permitido en la marca.');
  return String(value);
};

function insertMetaSql({ spaceId, ownerHash, name, workerName, workerVersion, schemaVersion }) {
  if (!SPACE_ID.test(spaceId) || !OWNER_HASH.test(ownerHash) || !SPACE_RESOURCE.test(workerName)) throw new Error('Datos de la marca inválidos.');
  const cleanName = String(name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (!cleanName) throw new Error('Datos de la marca inválidos.');
  // `OR IGNORE`: repetir el paso nunca cambia el dueño ni el identificador ya guardados.
  return 'INSERT OR IGNORE INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_version, schema_version, state, step, created_at, updated_at) ' +
    `VALUES (1, ${sqlText(MARKER)}, ${sqlText(spaceId)}, ${sqlText(ownerHash)}, ${sqlText(cleanName)}, ${sqlText(workerName)}, ` +
    `${sqlInt(workerVersion)}, ${sqlInt(schemaVersion)}, 'creating', 'meta_written', unixepoch(), unixepoch())`;
}

/**
 * Marca para un espacio creado antes de `0007_space_meta` (sin fila): la escribe
 * la actualización desde la sesión de quien lo organiza, ya `ready` porque el alta
 * se hizo hace tiempo. `OR IGNORE`: si la fila ya existe no cambia nada.
 */
function backfillMetaSql({ spaceId, ownerHash, name, workerName, workerUrl, workerVersion, schemaVersion }) {
  if (!SPACE_ID.test(spaceId) || !OWNER_HASH.test(ownerHash) || !SPACE_RESOURCE.test(workerName)) throw new Error('Datos de la marca inválidos.');
  if (!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(workerUrl)) throw new Error('Dirección inválida.');
  const cleanName = String(name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (!cleanName) throw new Error('Datos de la marca inválidos.');
  return 'INSERT OR IGNORE INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_url, worker_version, schema_version, state, step, created_at, updated_at) ' +
    `VALUES (1, ${sqlText(MARKER)}, ${sqlText(spaceId)}, ${sqlText(ownerHash)}, ${sqlText(cleanName)}, ${sqlText(workerName)}, ${sqlText(workerUrl)}, ` +
    `${sqlInt(workerVersion)}, ${sqlInt(schemaVersion)}, 'ready', 'bootstrap_pending', unixepoch(), unixepoch())`;
}

/** Avanza el paso y las versiones. Nunca retrocede el paso ni toca el estado `ready`. */
function updateMetaSql({ step, workerUrl, workerVersion, schemaVersion }) {
  if (stepIndex(step) < 0) throw new Error('Paso inválido.');
  const sets = [`step = ${sqlText(step)}`, `state = CASE WHEN state = 'ready' THEN 'ready' ELSE ${sqlText(stateForStep(step))} END`, 'updated_at = unixepoch()'];
  if (workerUrl !== undefined) {
    if (!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(workerUrl)) throw new Error('Dirección inválida.');
    sets.push(`worker_url = ${sqlText(workerUrl)}`);
  }
  if (workerVersion !== undefined) sets.push(`worker_version = ${sqlInt(workerVersion)}`);
  if (schemaVersion !== undefined) sets.push(`schema_version = ${sqlInt(schemaVersion)}`);
  return `UPDATE gtm_agent_space_meta SET ${sets.join(', ')} WHERE id = 1`;
}

const readMetaSql = (table) => 'SELECT marker, space_id AS spaceId, owner_email_hash AS ownerEmailHash, name, worker_name AS workerName, ' +
  'worker_url AS workerUrl, worker_version AS workerVersion, schema_version AS schemaVersion, state, step, created_at AS createdAt ' +
  `FROM ${table} WHERE id = 1`;
const READ_META_SQL = readMetaSql('gtm_agent_space_meta');
const LEGACY_READ_META_SQL = readMetaSql(LEGACY.metaTable);

const isNoSuchTable = (error) => /no such table/i.test(`${error?.detail ?? ''} ${error?.message ?? ''}`);

/**
 * Fila de la marca: primero la tabla actual y, si la base todavía no la tiene (espacio sin actualizar),
 * la anterior. `run(sql)` devuelve las filas. Sin ninguna de las dos tablas, lanza el error de la actual.
 */
async function readMetaRow(run) {
  try { return (await run(READ_META_SQL))[0]; } catch (error) {
    if (!isNoSuchTable(error)) throw error;
    try { return (await run(LEGACY_READ_META_SQL))[0]; } catch (legacyError) {
      if (isNoSuchTable(legacyError)) throw error;
      throw legacyError;
    }
  }
}
/** Cuántas personas y credenciales tiene: con alguna, el espacio ya se usa y no se borra. */
const COUNT_ACCOUNTS_SQL = 'SELECT (SELECT COUNT(*) FROM members) AS members, (SELECT COUNT(*) FROM member_credentials) AS credentials';

/** Fila de la marca validada, o `null` si no es la marca de GTM Tracking Agent. */
function parseMeta(row) {
  if (!row || (row.marker !== MARKER && row.marker !== LEGACY.marker) || !SPACE_ID.test(row.spaceId ?? '') || !OWNER_HASH.test(row.ownerEmailHash ?? '') ||
      !SPACE_RESOURCE.test(row.workerName ?? '') || stepIndex(row.step) < 0 ||
      !['creating', 'awaiting_setup', 'ready'].includes(row.state)) return null;
  return {
    spaceId: row.spaceId, ownerEmailHash: row.ownerEmailHash, name: String(row.name ?? '').slice(0, 80), workerName: row.workerName,
    workerUrl: typeof row.workerUrl === 'string' ? row.workerUrl : null,
    workerVersion: Number.isInteger(row.workerVersion) ? row.workerVersion : null,
    schemaVersion: Number.isInteger(row.schemaVersion) ? row.schemaVersion : null,
    state: row.state, step: row.step, createdAt: Number.isInteger(row.createdAt) ? row.createdAt : null,
  };
}

module.exports = {
  MARKER, PROBE_PATH, LEGACY, PROTOCOL, SPACE_RESOURCE, SPACE_ID, DATABASE_ID, STEPS, READ_META_SQL, LEGACY_READ_META_SQL, COUNT_ACCOUNTS_SQL,
  readMetaRow, ownerEmailHashMatches,
  stepIndex, stateForStep, ownerEmailHash, insertMetaSql, backfillMetaSql, updateMetaSql, parseMeta,
};
