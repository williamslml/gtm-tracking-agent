const { spawn } = require('node:child_process');
const path = require('node:path');

/** Mensajes de la creación para la interfaz, por código del provisionador. */
const PROVISION_MESSAGES = Object.freeze({
  invalid_name: 'El nombre del espacio debe tener entre 1 y 80 caracteres.',
  invalid_account: 'Elige una cuenta de Cloudflare.',
  invalid_request: 'Los datos del espacio no son válidos.',
  cloudflare_not_connected: 'Conecta tu cuenta de Cloudflare.',
  cloudflare_account_unavailable: 'La cuenta de Cloudflare seleccionada ya no está disponible.',
  name_collision: 'No se pudo elegir un nombre libre en Cloudflare. Inténtalo nuevamente.',
  resume_not_found: 'No se encontró el espacio que querías retomar.',
  not_yours: 'Este espacio no es tuyo. Para entrar necesitas una invitación.',
  space_already_ready: 'Este espacio ya está en uso.',
  bundle_invalid: 'No se encontró la versión del servicio compartido.',
  sdk_not_served: 'El espacio se publicó, pero todavía no sirve el SDK de tracking. Retómalo para volver a intentarlo.',
});

/** Convierte el `código: detalle` que escribe `scripts/provision-space.cjs` en un mensaje para la persona. */
function provisionMessage(stderr) {
  const text = String(stderr ?? '').trim();
  const match = /^([a-z_]+): ?([\s\S]*)$/.exec(text);
  if (!match) return text.slice(0, 1200) || 'No se pudo crear el espacio en Cloudflare.';
  const [, code, rest] = match;
  if (code === 'interrupted') return rest || 'No se terminó de crear el espacio. Puedes retomarlo o eliminarlo.';
  return PROVISION_MESSAGES[code] ?? (rest && rest !== code ? rest.slice(0, 1200) : 'No se pudo crear el espacio en Cloudflare.');
}

/**
 * Ejecuta la creación en un proceso aparte (`scripts/provision-space.cjs`) para que un
 * fallo o un cuelgue de Wrangler no afecte al proceso principal. Devuelve lo que el
 * proceso imprime: dirección, secreto de alta de un solo uso y carpeta de trabajo.
 */
function runProvisioning(repoRoot, input) {
  const script = path.join(__dirname, '..', 'scripts', 'provision-space.cjs');
  return new Promise((resolve, reject) => {
    const child = spawn('node', [script], { cwd: repoRoot, env: { ...process.env, GTM_AGENT_REPO_ROOT: repoRoot }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); if (stdout.length > 32768) child.kill(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); if (stderr.length > 32768) child.kill(); });
    const timer = setTimeout(() => { child.kill(); reject(new Error('La configuración tardó demasiado. Revisa Cloudflare e inténtalo nuevamente.')); }, 8 * 60_000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('No se pudo iniciar la configuración del espacio.')); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(provisionMessage(stderr)));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Cloudflare terminó la configuración sin devolver los datos del espacio.')); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

module.exports = { runProvisioning, provisionMessage, PROVISION_MESSAGES };
