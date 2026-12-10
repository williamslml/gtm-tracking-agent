// Crea (o retoma) la base D1 y el Worker del espacio en la cuenta Cloudflare elegida, con
// la sesión de Wrangler de este equipo. Devuelve por stdout (privado, solo para el
// proceso principal) la dirección y el secreto de un solo uso para el alta.
// La lógica vive en `src/space-provisioner.cjs` (reanudable y con pruebas); aquí solo
// se lee la solicitud, se prepara Wrangler y se informa el resultado.
const os = require('node:os');
const path = require('node:path');
const { resolveAppFolder } = require('../src/app-paths.cjs');
const { provisionSpace } = require('../src/space-provisioner.cjs');
const { SpaceError, sanitize } = require('../src/space-project.cjs');
const { createWranglerRunner } = require('../src/space-update.cjs');

function readStdin() {
  return new Promise((resolve, reject) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { raw += chunk; if (raw.length > 4096) reject(new Error('Solicitud demasiado grande.')); });
    process.stdin.on('end', () => { try { resolve(JSON.parse(raw)); } catch { reject(new Error('No se pudo leer la solicitud de configuración.')); } });
  });
}

async function main() {
  const repoRoot = process.env.GTM_AGENT_REPO_ROOT;
  if (!repoRoot) throw new Error('No se encontró el código del servicio compartido.');
  const input = await readStdin();
  const spacesRoot = path.join(resolveAppFolder(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')), 'spaces');
  try {
    const result = await provisionSpace({ input, repoRoot, spacesRoot, runWrangler: createWranglerRunner({ repoRoot }) });
    process.stdout.write(JSON.stringify({ workerUrl: result.workerUrl, setupSecret: result.setupSecret, workId: result.workId, resourceName: result.resourceName }));
  } catch (error) {
    // Con recursos ya creados, no se muestra el detalle de Wrangler: se explica cómo seguir.
    if (error instanceof SpaceError && error.interrupted) {
      process.stderr.write('interrupted: No se terminó de crear el espacio. Puede que se hayan creado recursos en Cloudflare. Puedes retomarlo o eliminarlo.');
    } else {
      process.stderr.write(`${error instanceof SpaceError ? error.code : 'failed'}: ${sanitize(error instanceof SpaceError ? error.detail ?? error.code : error?.message)}`);
    }
    process.exitCode = 1;
  }
}

main().catch((error) => {
  process.stderr.write(`failed: ${sanitize(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 1;
});
