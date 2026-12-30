/**
 * Arranca el servidor empaquetado y le pide sus herramientas, como hace Claude Code.
 *   node scripts/check-server.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const data = mkdtempSync(join(tmpdir(), 'gtm-servidor-'));
const client = new Client({ name: 'check-server', version: '1' });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../plugin/server/index.mjs', import.meta.url))],
      env: { GTM_AGENT_DATA_DIR: data },
    })
  );
  const { tools } = await client.listTools();
  if (tools.length === 0) throw new Error('El servidor no ofrece ninguna herramienta.');
  console.log(`El servidor arranca con Node ${process.versions.node} y ofrece ${tools.length} herramientas.`);
} finally {
  await client.close();
  rmSync(data, { recursive: true, force: true });
}
