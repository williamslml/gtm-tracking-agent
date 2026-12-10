/**
 * Ver DEVELOPMENT.md — mismo criterio que los scripts dev/start de
 * package.json: tsx en desarrollo, dist/ compilado en producción.
 */
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { MCP_ENV_ALLOWLIST, resolveServerCommand } from '../src/ai/mcp-client.js';

vi.mock('@ai-sdk/mcp', async () => {
  const actual = await vi.importActual<typeof import('@ai-sdk/mcp')>('@ai-sdk/mcp');
  return { ...actual, experimental_createMCPClient: vi.fn().mockResolvedValue({ tools: vi.fn() }) };
});
vi.mock('@ai-sdk/mcp/mcp-stdio', () => ({ Experimental_StdioMCPTransport: vi.fn() }));

describe('getSharedMcpClient', () => {
  beforeEach(async () => {
    const { resetSharedMcpClientForTests } = await import('../src/ai/mcp-client.js');
    resetSharedMcpClientForTests();
    vi.clearAllMocks();
  });

  it('reutiliza la misma conexión entre llamadas (no spawnea un proceso por turno de chat)', async () => {
    const ai = await import('@ai-sdk/mcp');
    const { getSharedMcpClient } = await import('../src/ai/mcp-client.js');

    const first = await getSharedMcpClient();
    const second = await getSharedMcpClient();

    expect(first).toBe(second);
    expect(ai.experimental_createMCPClient).toHaveBeenCalledTimes(1);
  });

  it('resetSharedMcpClientForTests fuerza una reconexión', async () => {
    const ai = await import('@ai-sdk/mcp');
    const { getSharedMcpClient, resetSharedMcpClientForTests } = await import('../src/ai/mcp-client.js');

    await getSharedMcpClient();
    resetSharedMcpClientForTests();
    await getSharedMcpClient();

    expect(ai.experimental_createMCPClient).toHaveBeenCalledTimes(2);
  });
});

describe('resolveServerCommand', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('corre el servidor compilado con node en producción, cargando .env solo si existe', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('GTM_AGENT_NODE_PATH', undefined);
    expect(resolveServerCommand()).toMatchObject({
      command: 'node',
      args: ['--env-file-if-exists=.env', 'dist/src/mcp/server.js'],
    });
  });

  it('corre el .ts directo con tsx fuera de producción', () => {
    vi.stubEnv('NODE_ENV', 'development');
    // En Windows, ni 'npx' ni 'npx.cmd' funcionan con spawn(shell:false) —
    // ver el comentario en mcp-client.ts. Hay que pasar por cmd.exe.
    const expected =
      process.platform === 'win32'
        ? { command: 'cmd.exe', args: ['/d', '/s', '/c', 'npx', 'tsx', '--env-file-if-exists=.env', 'src/mcp/server.ts'] }
        : { command: 'npx', args: ['tsx', '--env-file-if-exists=.env', 'src/mcp/server.ts'] };
    expect(resolveServerCommand()).toMatchObject(expected);
  });

  it.each(['production', 'development'])('en %s reenvía las variables de correo que usan los avisos de publicación', (mode) => {
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv('RESEND_API_KEY', 'clave-de-prueba');
    vi.stubEnv('NOTIFICATIONS_FROM_EMAIL', 'avisos@ejemplo.com');

    expect(resolveServerCommand().env).toMatchObject({
      RESEND_API_KEY: 'clave-de-prueba',
      NOTIFICATIONS_FROM_EMAIL: 'avisos@ejemplo.com',
    });
  });

  it('no reenvía secretos ajenos del proceso padre', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const unrelated = ['AWS_SECRET_ACCESS_KEY', 'ANTHROPIC_API_KEY', 'CLOUDFLARE_API_TOKEN', 'INNGEST_SIGNING_KEY'];
    for (const key of unrelated) vi.stubEnv(key, 'no-debe-salir');

    const env = resolveServerCommand().env ?? {};

    for (const key of unrelated) expect(env).not.toHaveProperty(key);
    expect(Object.values(env)).not.toContain('no-debe-salir');
    expect(Object.keys(env).filter((key) => !(MCP_ENV_ALLOWLIST as readonly string[]).includes(key))).toEqual([]);
  });

  it('la lista permitida cubre toda variable que lee el código del servidor MCP', () => {
    // Recorre los imports relativos desde mcp/server.ts: así una variable nueva
    // sin agregar a la lista falla acá y no en producción.
    const pending = [resolve('src/mcp/server.ts')];
    const seen = new Set<string>();
    const read = new Set<string>();
    while (pending.length > 0) {
      const file = pending.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(/process\.env\.([A-Z0-9_]+)/g)) read.add(match[1]!);
      for (const match of source.matchAll(/(?:from\s+|import\(\s*)'(\.[^']+)\.js'/g)) {
        const base = resolve(dirname(file), match[1]!);
        const target = [`${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
        if (target) pending.push(target);
      }
    }
    read.delete('VITEST');

    expect([...read].filter((key) => !(MCP_ENV_ALLOWLIST as readonly string[]).includes(key))).toEqual([]);
    expect(read.has('RESEND_API_KEY')).toBe(true);
  });
});
