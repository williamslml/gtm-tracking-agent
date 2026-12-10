const { randomBytes } = require('node:crypto');
const { readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { publishSpaceLocation } = require('./space-update.cjs');

// Un Worker recién publicado tarda en responder. En una cuenta que publica por
// primera vez, el certificado de su subdominio workers.dev puede demorar varios
// minutos (comprobado en la nube el 2026-12-05), así que se insiste unos 6 minutos.
const RETRY_DELAYS_MS = [2000, 4000, 8000, 15000, 15000, 30000, 30000, 30000, 45000, 60000, 60000, 60000];
const retryable = (result) => result.status === 0 || result.status === 404 || result.status >= 500 ||
  result.error === 'invalid_response' || result.error === 'setup_not_authorized';

/**
 * Registra a la persona organizadora y su dispositivo en el espacio recién creado.
 * `pending` sale exclusivamente del proceso de provisión, nunca de IPC, y el
 * secreto de configuración nunca llega al renderer.
 */
async function completeSpaceProvisioning({ pending, identity, spaceKey, name, displayName, accountId, spacesRoot, proofKeys,
  client, directory, deleteSetupSecret, retryDelays = RETRY_DELAYS_MS }) {
  if (!pending || typeof pending.workId !== 'string' || !/^[a-f0-9]{8}-[A-Za-z0-9]{6}$/.test(pending.workId) ||
      typeof pending.setupSecret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pending.setupSecret) ||
      typeof pending.workerUrl !== 'string' || typeof spaceKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(spaceKey) ||
      typeof identity?.accountId !== 'string' || typeof identity.email !== 'string') {
    throw new Error('No se pudo completar la configuración del espacio.');
  }
  const base = realpathSync(spacesRoot);
  const folder = realpathSync(path.join(base, pending.workId));
  if (path.relative(base, folder) !== pending.workId) throw new Error('No se pudo recuperar la configuración del espacio.');
  const recoveryFile = path.join(folder, 'recovery.json');
  let recovery;
  try { recovery = JSON.parse(readFileSync(recoveryFile, 'utf8')); } catch { throw new Error('No se pudo recuperar la configuración del espacio.'); }
  if (recovery.accountId !== accountId || recovery.workerUrl !== pending.workerUrl || recovery.status !== 'bootstrap_pending') {
    throw new Error('Los datos de recuperación del espacio no coinciden.');
  }

  function recordRecovery(status) {
    recovery = { ...recovery, status };
    const temporary = `${recoveryFile}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(recovery, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, recoveryFile);
    } finally {
      try { unlinkSync(temporary); } catch { /* Ya se movió o no llegó a crearse. */ }
    }
  }

  proofKeys.ensureKey(identity.accountId, pending.workerUrl);
  const request = () => client.request({
    accountId: identity.accountId, origin: pending.workerUrl, method: 'POST', path: '/v1/bootstrap',
    body: { setupSecret: pending.setupSecret, name: name.trim(), email: identity.email, key: spaceKey,
      ...(typeof displayName === 'string' ? { displayName: displayName.trim().slice(0, 100) } : {}) },
  });
  // Repetir es seguro: el Worker devuelve la misma respuesta al mismo dispositivo.
  let result = await request();
  for (const wait of retryDelays) {
    if (result.ok || !retryable(result)) break;
    await delay(wait);
    result = await request();
  }
  if (!result.ok) {
    recordRecovery('bootstrap_failed');
    throw new Error('Cloudflare creó el servicio, pero no se pudo registrar el espacio. Revisa tu cuenta de Cloudflare antes de crear otro.');
  }

  const space = directory.save(identity.accountId, { workerUrl: pending.workerUrl, name: result.data.spaceName, role: 'owner' });
  // El espacio guarda dónde vive en Cloudflare (sin secretos) para poder
  // actualizarlo desde otro computador. Si falla, se reintenta al actualizar.
  await publishSpaceLocation(client, identity.accountId, pending.workerUrl, recovery);
  recordRecovery('setup_cleanup_pending');
  try {
    await deleteSetupSecret(path.join(folder, 'worker'));
    recordRecovery('ready');
  } catch {
    // El secreto ya no sirve: el espacio está inicializado y rechaza otra alta.
  }
  return space;
}

module.exports = { completeSpaceProvisioning };
