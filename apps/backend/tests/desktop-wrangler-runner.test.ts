/**
 * Ejecución de Wrangler desde el proceso principal (space-update.cjs, createWranglerRunner).
 * En Electron `process.execPath` es la app, no Node, y Wrangler no corre bien con ella: se
 * usa el Node del equipo (en las pruebas, el propio Node). Un directorio de trabajo
 * inexistente hace que el arranque falle con «No se pudo iniciar la conexión con Cloudflare».
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const { createWranglerRunner }: any = load('../../desktop/src/space-update.cjs');
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('createWranglerRunner', () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-wrangler-'));
    const bin = path.join(repoRoot, 'node_modules', 'wrangler', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'wrangler.js'), 'process.stdout.write(JSON.stringify({ account: process.env.CLOUDFLARE_ACCOUNT_ID, args: process.argv.slice(2) }));');
  });
  afterEach(() => rmSync(repoRoot, { recursive: true, force: true }));

  it('ejecuta Wrangler y le pasa la cuenta y los argumentos', async () => {
    const run = createWranglerRunner({ repoRoot });
    const result = await run(['whoami', '--json'], { cwd: repoRoot, accountId: 'a'.repeat(32) });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ account: 'a'.repeat(32), args: ['whoami', '--json'] });
  });

  it('con un directorio de trabajo que no existe falla con el mensaje de conexión', async () => {
    const run = createWranglerRunner({ repoRoot });
    await expect(run(['whoami'], { cwd: path.join(repoRoot, 'no-existe') })).rejects.toThrow('No se pudo iniciar la conexión con Cloudflare.');
  });
});
