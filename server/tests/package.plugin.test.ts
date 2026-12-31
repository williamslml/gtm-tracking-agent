import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const plugin = join(root, 'plugin');
const playwright = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'));
const json = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'gtm-plugin-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('paquete del plugin', () => {
  it('plugin/server coincide con el código', () => {
    const { status, stderr } = spawnSync(process.execPath, [join(root, 'scripts/build-plugin.mjs'), '--check'], {
      encoding: 'utf8',
    });
    expect(stderr).toBe('');
    expect(status).toBe(0);
  }, 120_000);

  it('los scripts también corren desde una carpeta enlazada', () => {
    const link = join(temp, 'enlace');
    symlinkSync(join(root, 'scripts'), link, 'junction');
    try {
      const { status, stdout } = spawnSync(process.execPath, [join(link, 'announce-sdk.mjs')], { encoding: 'utf8' });
      expect(status).toBe(0);
      expect(stdout).toContain('No se creó nada');
      const build = spawnSync(process.execPath, [join(link, 'build-plugin.mjs'), '--check'], { encoding: 'utf8' });
      expect(build.stdout + build.stderr).not.toBe('');
    } finally {
      unlinkSync(link);
    }
  }, 120_000);

  it('las licencias incluyen las de las bibliotecas que Playwright trae dentro', () => {
    const plain = (text: string) => text.replaceAll('\r\n', '\n').trim();
    const licenses = readFileSync(join(plugin, 'server/THIRD_PARTY_LICENSES.txt'), 'utf8');
    const notices = plain(readFileSync(join(playwright, 'lib/utilsBundle.js.LICENSE'), 'utf8'));
    expect(licenses.includes(notices)).toBe(true);
  });

  it('npm run eval dice qué falta si no está Claude Code', () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'));
    const { status, stderr } = spawnSync(process.execPath, [join(root, 'scripts/eval-skills.mjs')], {
      encoding: 'utf8',
      env: { ...env, PATH: temp },
    });
    expect(status).toBe(1);
    expect(stderr).toContain('Instala Claude Code');
  }, 60_000);

  it('el marketplace y el plugin usan el mismo nombre, y la versión está en un solo lugar', () => {
    const [entry] = json('.claude-plugin/marketplace.json').plugins;
    const manifest = json('plugin/.claude-plugin/plugin.json');
    expect(entry).toMatchObject({ name: manifest.name, source: './plugin' });
    expect(entry.version).toBeUndefined();
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('nada apunta fuera de la carpeta del plugin', () => {
    const files = readdirSync(plugin, { recursive: true, withFileTypes: true }).filter(
      (item) => item.isFile() && /\.(json|md|mjs)$/.test(item.name)
    );
    for (const { parentPath, name } of files) {
      const text = readFileSync(join(parentPath, name), 'utf8');
      expect(text.includes(root) || text.includes(root.replaceAll('\\', '/')), name).toBe(false);
      if (!parentPath.includes(join('plugin', 'server')))
        expect(text, name).not.toMatch(/\.\.\/(server|sdk|node_modules|docs)\//);
    }
  });

  it('dos sesiones arrancan copiadas a otra carpeta, solo escriben protocolo y se cierran con la entrada', async () => {
    const folder = join(temp, 'Mi carpeta ñandú');
    // `cpSync` de Node 25 no copia a rutas con tildes en Windows.
    // Las evals son un millar de archivos y el servidor no las usa.
    await cp(plugin, join(folder, 'plugin'), {
      recursive: true,
      filter: (path) => !path.startsWith(join(plugin, 'evals')),
    });
    const session = async (alias: string) => {
      const child = spawn(process.execPath, [join(folder, 'plugin/server/index.mjs')], {
        cwd: folder,
        env: { ...process.env, GTM_AGENT_DATA_DIR: join(folder, 'datos locales') },
      });
      let output = '';
      const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      const answered = new Promise<void>((resolve) => {
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk;
          if (output.includes('"id":2')) resolve();
        });
      });
      const closed = new Promise<number | null>((resolve) => child.once('exit', resolve));
      send({
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'prueba', version: '1' } },
      });
      send({ method: 'notifications/initialized' });
      send({
        id: 2,
        method: 'tools/call',
        params: { name: 'gtm_save_knowledge_event', arguments: { name: alias, description: 'Descripción con ñ.' } },
      });
      await answered;
      child.stdin.end();
      expect(await closed).toBe(0);
      return output
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    };
    const sessions = await Promise.all([session('evento_uno'), session('evento_dos')]);
    for (const messages of sessions) {
      expect(messages.every((message) => message.jsonrpc === '2.0')).toBe(true);
      expect(messages.find((message) => message.id === 1).result.serverInfo.version).toBe(
        json('plugin/.claude-plugin/plugin.json').version
      );
      expect(messages.find((message) => message.id === 2).result.isError).toBeFalsy();
    }
    // Ninguna pisó lo que escribió la otra.
    const saved = readdirSync(join(folder, 'datos locales'), { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile() && item.name.endsWith('.md'))
      .map((item) => readFileSync(join(item.parentPath, item.name), 'utf8'))
      .join('\n');
    expect(saved).toContain('evento_uno');
    expect(saved).toContain('evento_dos');
  }, 90_000);
});
