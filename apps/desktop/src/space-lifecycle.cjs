const { createSpaceCleanup } = require('./space-cleanup.cjs');
const { completeSpaceProvisioning } = require('./complete-space-provisioning.cjs');
const { createSpaceDiscovery } = require('./space-discovery.cjs');
const { PROVISION_MESSAGES, runProvisioning } = require('./space-provision-runner.cjs');
const { SpaceError } = require('./space-project.cjs');
const { SPACE_RESOURCE } = require('./space-meta.cjs');

/**
 * Ciclo de vida de los espacios en la cuenta de Cloudflare de quien organiza: detectar
 * antes de crear, crear o retomar, entrar a uno que ya existe y eliminar una creación
 * a medias. Cada operación devuelve `{ ok, ... }` con un `message` para la interfaz y un
 * `error` estable; ninguna filtra secretos ni datos de otras personas.
 */

const MESSAGES = Object.freeze({
  ...PROVISION_MESSAGES,
  busy: 'Ya hay una operación con Cloudflare en curso. Espera a que termine.',
  space_exists: 'Ya tienes un espacio en esta cuenta.',
  detect_failed: 'No se pudo revisar tu cuenta de Cloudflare. Inténtalo nuevamente.',
  cloudflare_failed: 'Cloudflare no respondió como se esperaba. Inténtalo nuevamente.',
  space_in_use: 'Este espacio ya tiene personas. No se puede eliminar.',
  confirmation_required: 'Confirma el nombre del espacio que vas a eliminar.',
  not_found: 'No se encontró el espacio en tu cuenta de Cloudflare.',
  delete_failed: 'No se pudo eliminar. Inténtalo nuevamente.',
  login_failed: 'No se pudo iniciar sesión en el espacio. Revisa tu contraseña o pide una invitación.',
  invalid_request: 'Los datos no son válidos.',
});
const messageFor = (error) => (error instanceof SpaceError ? MESSAGES[error.code] : null) ?? (error instanceof Error && !(error instanceof SpaceError) ? error.message : null) ?? 'No se pudo completar la operación. Inténtalo nuevamente.';

function createSpaceLifecycle({
  repoRoot, spacesRoot, runWrangler, identity, accounts, service, directory, proofKeys, client, cloudflare,
  discovery = createSpaceDiscovery({ repoRoot, spacesRoot, runWrangler }),
  cleanup = createSpaceCleanup({ spacesRoot, runWrangler }),
  provision = runProvisioning, complete = completeSpaceProvisioning,
}) {
  let busy = false;

  /** Una sola operación con Cloudflare a la vez: crear, retomar y eliminar comparten el candado. */
  async function exclusive(task) {
    if (busy) return { ok: false, error: 'busy', message: MESSAGES.busy };
    busy = true;
    try { return await task(); } catch (error) {
      return { ok: false, error: error instanceof SpaceError ? error.code : 'failed', message: messageFor(error) };
    } finally { busy = false; }
  }

  const validAccount = (value) => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);

  async function detectFor(account, accountId) {
    const found = await accounts.lookup({ email: account.email, dirKey: account.dirKey });
    const result = await discovery.detect({
      accountId, email: account.email, listedOrigins: found.ok ? found.spaces.map((item) => item.origin) : [],
    });
    return { ...result, directoryAvailable: found.ok };
  }

  /** Qué hay ya en la cuenta de Cloudflare: espacios propios completos, a medias y de otras personas (solo cuántos). */
  async function detect({ accountId }) {
    if (!validAccount(accountId)) return { ok: false, error: 'invalid_request', message: MESSAGES.invalid_request };
    try { return await detectFor(identity.requireUnlocked(), accountId); } catch (error) {
      return { ok: false, error: error instanceof SpaceError ? error.code : 'detect_failed', message: messageFor(error) };
    }
  }

  /**
   * Crea un espacio o retoma uno interrumpido (`resourceName`). Un espacio nuevo exige
   * `allowAnother` si la persona ya tiene uno completo en esa cuenta.
   */
  function create({ name, accountId, displayName, allowAnother = false, resourceName }) {
    return exclusive(async () => {
      if (typeof name !== 'string' || (!resourceName && !name.trim()) || name.trim().length > 80 || !validAccount(accountId) ||
          (displayName !== undefined && (typeof displayName !== 'string' || displayName.length > 100)) ||
          (resourceName !== undefined && (typeof resourceName !== 'string' || !SPACE_RESOURCE.test(resourceName)))) {
        return { ok: false, error: 'invalid_request', message: 'Los datos del espacio no son válidos.' };
      }
      // Exige la sesión desbloqueada antes de tocar Cloudflare.
      const account = identity.requireUnlocked();
      if (!repoRoot) throw new Error('No se encontró la carpeta de desarrollo.');
      let spaceName = name.trim();
      if (!resourceName && !spaceName) throw new SpaceError('invalid_name');
      let detected;
      try { detected = await detectFor(account, accountId); } catch (error) {
        return { ok: false, error: 'detect_failed', message: error instanceof SpaceError ? messageFor(error) : MESSAGES.detect_failed };
      }
      if (resourceName) {
        const partial = detected.spaces.find((item) => item.kind === 'own_partial' && item.resourceName === resourceName);
        if (!partial) return { ok: false, error: 'resume_not_found', message: MESSAGES.resume_not_found };
        spaceName = partial.name || spaceName;
      } else if (!allowAnother && detected.spaces.some((item) => item.kind === 'own_complete')) {
        return { ok: false, error: 'space_exists', message: MESSAGES.space_exists };
      }
      const pending = await provision(repoRoot, {
        name: spaceName, accountId, ownerEmail: account.email, ...(resourceName ? { resume: { resourceName } } : {}),
      });
      const space = await complete({
        pending, identity: { accountId: account.accountId, email: account.email }, spaceKey: account.spaceKey(pending.workerUrl),
        name: spaceName, displayName: displayName ?? account.displayName ?? undefined, accountId,
        spacesRoot, proofKeys, client, directory,
        deleteSetupSecret: (project) => cloudflare.deleteSetupSecret(project, accountId),
      });
      await identity.registerInDirectory(space);
      return { ok: true, space };
    });
  }

  /** Entra a un espacio propio que ya existe en la cuenta: lo agrega a este equipo con la clave de la cuenta. */
  function connectExisting({ accountId, resourceName }) {
    return exclusive(async () => {
      if (!validAccount(accountId) || typeof resourceName !== 'string' || !SPACE_RESOURCE.test(resourceName)) {
        return { ok: false, error: 'invalid_request', message: MESSAGES.invalid_request };
      }
      const account = identity.requireUnlocked();
      const detected = await detectFor(account, accountId);
      const found = detected.spaces.find((item) => item.kind === 'own_complete' && item.resourceName === resourceName);
      if (!found?.workerUrl) return { ok: false, error: 'not_found', message: MESSAGES.not_found };
      const result = await service.login(account.accountId, { workerUrl: found.workerUrl, email: account.email, key: account.spaceKey(found.workerUrl) });
      if (!result.ok) return { ok: false, error: result.error ?? 'login_failed', message: MESSAGES.login_failed };
      await identity.registerInDirectory(result.space);
      return { ok: true, space: result.space };
    });
  }

  /** Elimina una creación a medias de esta persona. `confirmName` tiene que ser el nombre exacto del recurso. */
  function deleteIncomplete({ accountId, resourceName, confirmName }) {
    return exclusive(async () => {
      const account = identity.requireUnlocked();
      await cleanup.deleteIncomplete({ accountId, resourceName, confirmName, email: account.email });
      return { ok: true };
    });
  }

  return Object.freeze({ detect, create, connectExisting, deleteIncomplete });
}

module.exports = { createSpaceLifecycle, MESSAGES };
