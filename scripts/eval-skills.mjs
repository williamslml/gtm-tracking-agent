/**
 * Prueba las skills con Claude y un servidor simulado. Antes copia las firmas
 * reales de las herramientas, para que Claude las llame como en el plugin.
 * Los argumentos pasan a `claude plugin eval`, por ejemplo `--case publish-con-confirmacion`.
 * En `evals-sin-herramientas` no hay respuestas simuladas: así Claude ve lo mismo que cuando
 * el servidor no arranca. Es otra carpeta porque un caso no puede quitar las de `evals`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const plugin = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const found = spawnSync('claude', ['--version'], { stdio: 'ignore' });
if (found.error) {
  console.error('No se encontró el programa claude. Instala Claude Code, abre otra terminal y vuelve a intentarlo.');
  process.exit(1);
}

const data = mkdtempSync(join(tmpdir(), 'gtm-eval-'));
const client = new Client({ name: 'eval-skills', version: '1.0.0' });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(plugin, 'server', 'index.mjs')],
      env: { ...process.env, GTM_AGENT_DATA_DIR: data },
    })
  );
  const { tools } = await client.listTools();
  writeFileSync(join(plugin, 'evals', 'mocks', 'gtm', '_tools.json'), JSON.stringify({ tools }));
} finally {
  await client.close();
  rmSync(data, { recursive: true, force: true });
}

const args = process.argv.slice(2);
const at = args.findIndex((arg) => /^--case(=|$)/.test(arg));
const wanted = at < 0 ? '*' : (args[at].split('=')[1] ?? args[at + 1] ?? '*');
const pattern = new RegExp(`^${wanted.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
const folders = ['evals-sin-herramientas', 'evals'].filter((folder) =>
  readdirSync(join(plugin, folder)).some((name) => pattern.test(name))
);

// El juez por defecto es un modelo pequeño que da por mala una respuesta correcta si su formato es otro.
const options = [
  '--runs',
  '1',
  '--ablation',
  'none',
  '--no-publish',
  '--trust-plugin',
  '--judge-model',
  'sonnet',
  ...args,
];
for (const folder of folders.length > 0 ? folders : ['evals']) {
  const result = spawnSync('claude', ['plugin', 'eval', plugin, '--eval-dir', folder, ...options], {
    stdio: 'inherit',
  });
  if (result.status === null) console.error(`Las evals se interrumpieron: ${result.error?.message ?? result.signal}.`);
  process.exitCode = Math.max(Number(process.exitCode ?? 0), result.status ?? 1);
}
