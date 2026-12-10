import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import release from './release.json';

const load = createRequire(import.meta.url);
const { validateManifest, renderWranglerConfig, DEFAULT_MANIFEST } = load('../../desktop/src/space-manifest.cjs');

type Found = { d1: string[]; kv: string[]; r2: string[]; queues: string[]; vars: string[]; unsupported: string[] };

const TABLES: Record<string, keyof Omit<Found, 'vars' | 'unsupported'>> = {
  d1_databases: 'd1', kv_namespaces: 'kv', r2_buckets: 'r2', 'queues.producers': 'queues',
};

/** Bindings de un `wrangler.toml`: lo que no encaja con un tipo del manifiesto se informa como no admitido. */
function bindingsOf(toml: string): Found {
  const found: Found = { d1: [], kv: [], r2: [], queues: [], vars: [], unsupported: [] };
  let table = '';
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[\[?([A-Za-z0-9_.-]+)\]?\]$/.exec(line);
    if (header) {
      table = header[1]!;
      continue;
    }
    if (table === 'vars') {
      const variable = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
      if (variable) found.vars.push(variable[1]!);
      continue;
    }
    const binding = /^binding\s*=\s*"([^"]+)"/.exec(line);
    if (!binding) continue;
    const kind = TABLES[table];
    if (kind) found[kind].push(binding[1]!);
    else found.unsupported.push(`${table}:${binding[1]}`);
  }
  return found;
}

const sorted = (values: string[]) => [...values].sort();
const manifest = validateManifest(release.manifest);
const template = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');

describe('manifiesto de versión del Worker', () => {
  it('es válido y lo lee el actualizador', () => {
    expect(() => validateManifest(release.manifest)).not.toThrow();
    expect(validateManifest(undefined)).toEqual(validateManifest(DEFAULT_MANIFEST));
  });

  it('declara todos los bindings de la plantilla wrangler.toml y ninguno de más', () => {
    const found = bindingsOf(template);
    expect(found.unsupported, 'Un tipo de binding nuevo exige ampliar el manifiesto y space-manifest.cjs').toEqual([]);
    expect(sorted(found.d1)).toEqual(sorted(manifest.bindings.d1));
    expect(sorted(found.kv)).toEqual(sorted(manifest.bindings.kv));
    expect(sorted(found.r2)).toEqual(sorted(manifest.bindings.r2));
    expect(sorted(found.queues)).toEqual(sorted(manifest.bindings.queues));
    expect(sorted(found.vars)).toEqual(sorted(Object.keys(manifest.bindings.vars)));
  });

  it('el wrangler.toml que genera la provisión tiene los mismos bindings que el manifiesto', () => {
    const resources = {
      kv: Object.fromEntries(manifest.bindings.kv.map((name: string) => [name, 'a'.repeat(32)])),
    };
    const generated = renderWranglerConfig({
      workerName: 'gtm-agent-prueba-1a2b3c4d', databaseName: 'gtm-agent-prueba-1a2b3c4d', databaseId: '11111111-2222-4333-8444-555555555555',
      compatibilityDate: '2026-11-21', manifest, resources,
    });
    const found = bindingsOf(generated);
    expect(found.unsupported).toEqual([]);
    expect(sorted(found.d1)).toEqual(sorted(manifest.bindings.d1));
    expect(sorted(found.kv)).toEqual(sorted(manifest.bindings.kv));
    expect(sorted(found.r2)).toEqual(sorted(manifest.bindings.r2));
    expect(sorted(found.queues)).toEqual(sorted(manifest.bindings.queues));
    expect(sorted(found.vars)).toEqual(sorted(Object.keys(manifest.bindings.vars)));
    expect(generated).toContain('migrations_dir = "migrations"');
  });

  it('declara la carpeta de archivos estáticos del SDK igual que la plantilla wrangler.toml, sin ejecutar el Worker', () => {
    expect(manifest.assets).toEqual({ directory: './public', runWorkerFirst: false });
    expect(template).toMatch(/^\[assets\]\r?\ndirectory = "\.\/public"\r?\nrun_worker_first = false\r?$/m);
    const generated = renderWranglerConfig({
      workerName: 'gtm-agent-prueba-1a2b3c4d', databaseName: 'gtm-agent-prueba-1a2b3c4d', databaseId: '11111111-2222-4333-8444-555555555555',
      compatibilityDate: '2026-11-21', manifest,
    });
    expect(generated).toContain('[assets]\ndirectory = "./public"\nrun_worker_first = false');
    // Sin binding: el Worker nunca lee los archivos, solo los sirve la plataforma.
    expect(generated.split('[assets]')[1]!.split('[')[0]).not.toContain('binding');
  });

  it('public/_headers sirve el SDK con CORS abierto, tipo JavaScript, nosniff y sin caché inmutable', () => {
    const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    for (const route of ['/sdk/v1/tracking-sdk.js', '/sdk/v1/tracker-qa.js']) {
      const block = headers.split(/\n\n/).find((part) => part.startsWith(route));
      expect(block, route).toBeDefined();
      expect(block).toContain('Content-Type: application/javascript');
      expect(block).toContain('Access-Control-Allow-Origin: *');
      expect(block).toContain('X-Content-Type-Options: nosniff');
      expect(block).toMatch(/Cache-Control: public, max-age=\d+, must-revalidate/);
    }
    // La ruta es estable: un navegador nunca debe quedarse con una versión vieja para siempre.
    expect(headers).not.toMatch(/immutable/i);
    // Solo se publican rutas del SDK: nada de la API pasa por aquí.
    expect(headers.split('\n').filter((line) => line.startsWith('/')).every((line) => line.startsWith('/sdk/v1/'))).toBe(true);
  });

  it('el Worker no usa la ruta /sdk/ para su API: la sirve la plataforma como archivos estáticos', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    expect(index).not.toMatch(/['"`]\/sdk\b/);
  });

  it('cada secreto que el Worker declara en env.ts figura en el manifiesto', () => {
    const env = readFileSync(new URL('./env.ts', import.meta.url), 'utf8');
    const block = /export type Bindings = \{([\s\S]*?)\n\};/.exec(env)?.[1] ?? '';
    const names = [...block.matchAll(/^\s{2}([A-Z][A-Z0-9_]*)\??:/gm)].map((match) => match[1]!);
    const known = new Set<string>([...manifest.bindings.d1, ...manifest.bindings.kv, ...manifest.bindings.r2, ...manifest.bindings.queues,
      ...Object.keys(manifest.bindings.vars), ...manifest.secrets.map((secret: { name: string }) => secret.name)]);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !known.has(name)), 'Un binding o secreto nuevo se declara en release.json (manifest)').toEqual([]);
  });

  it('el secreto de las cuentas no se regenera nunca y el de alta no se recrea al actualizar', () => {
    const byName = Object.fromEntries(manifest.secrets.map((secret: { name: string }) => [secret.name, secret]));
    expect(byName.PASSWORD_PEPPER).toMatchObject({ lifecycle: 'permanent', neverRegenerate: true });
    expect(byName.SETUP_SECRET).toMatchObject({ lifecycle: 'setup' });
  });

  it('rechaza un manifiesto mal formado', () => {
    expect(() => validateManifest({ bindings: { d1: ['OTRO'], kv: [], r2: [], queues: [] }, secrets: [] })).toThrow();
    expect(() => validateManifest({ bindings: { d1: ['DB'], kv: ['x y'], r2: [], queues: [] }, secrets: [] })).toThrow();
    expect(() => validateManifest({ bindings: { d1: ['DB'], kv: [], r2: [], queues: [] }, secrets: [{ name: 'A', since: 0, lifecycle: 'permanent' }] })).toThrow();
    const base = { bindings: { d1: ['DB'], kv: [], r2: [], queues: [] }, secrets: [] };
    // Solo `./public` y sin ejecutar el Worker primero: cualquier otra forma se rechaza.
    expect(() => validateManifest({ ...base, assets: { directory: '../secretos', runWorkerFirst: false } })).toThrow();
    expect(() => validateManifest({ ...base, assets: { directory: './public', runWorkerFirst: true } })).toThrow();
    expect(() => validateManifest({ ...base, assets: 'public' })).toThrow();
  });
});
