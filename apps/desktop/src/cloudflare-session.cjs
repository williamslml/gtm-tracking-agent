const { spawn } = require('node:child_process');
const path = require('node:path');

const OUTPUT_LIMIT = 1024 * 1024;

/** Sesión de Cloudflare administrada por Wrangler. GTM Tracking Agent no guarda sus credenciales. */
function createCloudflareSession({ repoRoot }) {
  function run(args, { timeoutMs, cwd, accountId, input } = {}) {
    if (!repoRoot) return Promise.reject(new Error('No se encontró la configuración de la aplicación.'));
    return new Promise((resolve, reject) => {
      const script = path.join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
      const env = { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false', ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}) };
      const child = spawn('node', [script, ...args], { cwd: cwd ?? repoRoot, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); if (stdout.length > OUTPUT_LIMIT) child.kill(); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); if (stderr.length > OUTPUT_LIMIT) child.kill(); });
      const timer = setTimeout(() => { child.kill(); reject(new Error('Cloudflare tardó demasiado en responder.')); }, timeoutMs ?? 30000);
      child.once('error', () => { clearTimeout(timer); reject(new Error('No se pudo iniciar la conexión con Cloudflare.')); });
      child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      child.stdin.end(input ?? '');
    });
  }

  async function status() {
    const result = await run(['whoami', '--json']);
    let data;
    for (const output of [result.stdout, result.stderr]) {
      try { data = JSON.parse(output.trim()); break; } catch { /* Intentar la otra salida. */ }
    }
    if (!data) throw new Error('No se pudo consultar Cloudflare. Revisa tu conexión.');
    if (data.loggedIn === false) return { connected: false, email: null, accounts: [] };
    if (result.code !== 0 || data.loggedIn !== true || !Array.isArray(data.accounts)) {
      throw new Error('No se pudieron consultar las cuentas de Cloudflare.');
    }
    return {
      connected: true,
      email: typeof data.email === 'string' ? data.email : null,
      accounts: data.accounts
        .filter((account) => typeof account.id === 'string' && /^[a-f0-9]{32}$/i.test(account.id) && typeof account.name === 'string')
        .map((account) => ({ id: account.id, name: account.name.slice(0, 200) })),
    };
  }

  /** `switchAccount` cierra la sesión de Wrangler de este equipo antes de abrir otra. */
  async function login({ switchAccount = false } = {}) {
    const current = await status();
    if (current.connected && !switchAccount) return current;
    if (current.connected) {
      const logout = await run(['logout'], { timeoutMs: 60000 });
      if (logout.code !== 0) throw new Error('No se pudo cerrar la sesión de Cloudflare.');
    }
    const result = await run(['login', '--browser', '--use-keyring'], { timeoutMs: 4 * 60_000 });
    if (result.code !== 0) throw new Error('No se completó la conexión con Cloudflare.');
    return status();
  }

  async function deleteSetupSecret(project, accountId) {
    const result = await run(['secret', 'delete', 'SETUP_SECRET'], { cwd: project, accountId, input: 'y\n', timeoutMs: 60000 });
    if (result.code !== 0) throw new Error('No se pudo terminar la configuración del espacio.');
  }

  return Object.freeze({ status, login, deleteSetupSecret });
}

module.exports = { createCloudflareSession };
