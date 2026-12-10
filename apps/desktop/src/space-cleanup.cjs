const path = require('node:path');
const { SPACE_RESOURCE, ownerEmailHashMatches } = require('./space-meta.cjs');
const {
  SpaceError, assertCloudflareAccount, listDatabases, listRecoveries, removeProject, writeRecovery,
} = require('./space-project.cjs');
const { inspectDatabase } = require('./space-discovery.cjs');

/**
 * Eliminación de una creación a medias («Eliminar y empezar de nuevo»). Es la única
 * operación de GTM Tracking Agent que borra recursos de Cloudflare, así que falla cerrado:
 *
 * - Solo toca un Worker y una base con el nombre exacto `gtm-agent-<nombre>-<8 hex>` que
 *   la persona confirmó, nunca otros de la cuenta.
 * - La base tiene que ser de esta persona: la marca guarda el hash de su correo; sin
 *   marca, solo vale lo que el registro de este equipo dice que creó en esa cuenta.
 * - Nunca un espacio con cuentas (personas o credenciales), ni uno ya marcado como listo.
 * - Se vuelve a contar las cuentas justo antes de borrar.
 * El Worker se borra primero para que no quede un servicio apuntando a una base borrada.
 */

const ALREADY_GONE = /not found|does not exist|code: 10007|code: 10090/i;
const NOT_READY_STATUSES = new Set(['preparing', 'creating', 'interrupted', 'bootstrap_pending', 'bootstrap_failed']);

function createSpaceCleanup({ spacesRoot, runWrangler }) {
  async function deleteIncomplete({ accountId, resourceName, confirmName, email }) {
    if (typeof resourceName !== 'string' || !SPACE_RESOURCE.test(resourceName)) throw new SpaceError('invalid_request');
    if (confirmName !== resourceName) throw new SpaceError('confirmation_required');
    if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId) || typeof email !== 'string' || !email) throw new SpaceError('invalid_request');
    const base = { cwd: spacesRoot, accountId };
    await assertCloudflareAccount(runWrangler, base);

    const database = (await listDatabases(runWrangler, base)).find((item) => item.name === resourceName);
    if (!database) throw new SpaceError('not_found');
    const entry = listRecoveries(spacesRoot).find((item) => item.recovery.accountId === accountId &&
      item.recovery.databaseName === resourceName && item.recovery.status !== 'deleted') ?? null;
    const context = { ...base, database: resourceName };

    const { meta, accounts } = await inspectDatabase(runWrangler, context);
    if (accounts > 0) throw new SpaceError('space_in_use');
    if (meta) {
      let owner = false;
      owner = ownerEmailHashMatches(meta.ownerEmailHash, meta.spaceId, email);
      if (!owner) throw new SpaceError('not_yours');
      if (meta.state === 'ready') throw new SpaceError('space_in_use');
    } else if (!entry) {
      throw new SpaceError('not_yours');
    }
    if (entry && !NOT_READY_STATUSES.has(entry.recovery.status)) throw new SpaceError('space_in_use');

    // Última comprobación: un alta que terminó mientras se confirmaba también frena el borrado.
    if ((await inspectDatabase(runWrangler, context)).accounts > 0) throw new SpaceError('space_in_use');

    const worker = await runWrangler(['delete', '--name', resourceName, '--force'], { ...base, timeoutMs: 120000 });
    if (worker.code !== 0 && !ALREADY_GONE.test(`${worker.stdout}\n${worker.stderr}`)) throw new SpaceError('delete_failed', worker.stderr || worker.stdout);
    const removed = await runWrangler(['d1', 'delete', resourceName, '-y'], { ...base, timeoutMs: 120000 });
    if (removed.code !== 0) throw new SpaceError('delete_failed', removed.stderr || removed.stdout);

    if (entry) {
      try { removeProject(path.join(entry.folder, 'worker')); } catch { /* Se limpia a mano si hace falta. */ }
      writeRecovery(entry.folder, { ...entry.recovery, status: 'deleted', deletedAt: new Date().toISOString() });
    }
    return { ok: true };
  }

  return Object.freeze({ deleteIncomplete });
}

module.exports = { createSpaceCleanup };
