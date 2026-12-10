/**
 * Paso del nombre anterior («Relay») al actual: carpetas de datos, base local y enlaces de la app.
 * Nada de lo que ya tenía la persona (sesión, llaves, espacios, enlaces enviados) puede perderse.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const load = createRequire(import.meta.url);
const paths = load('../../desktop/src/app-paths.cjs');
const urls = load('../../desktop/src/space-url.cjs');

const roots: string[] = [];
const tempRoot = () => { const dir = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-paths-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('carpeta de la app', () => {
  it('renombra la carpeta anterior y conserva su contenido', () => {
    const root = tempRoot();
    mkdirSync(path.join(root, 'Relay', 'identity'), { recursive: true });
    writeFileSync(path.join(root, 'Relay', 'identity', 'llave.bin'), 'secreto');
    const folder = paths.resolveAppFolder(root);
    expect(folder).toBe(path.join(root, 'GTM Tracking Agent'));
    expect(readFileSync(path.join(folder, 'identity', 'llave.bin'), 'utf8')).toBe('secreto');
    expect(existsSync(path.join(root, 'Relay'))).toBe(false);
  });

  it('no toca nada si ya existe la carpeta nueva', () => {
    const root = tempRoot();
    mkdirSync(path.join(root, 'Relay'));
    mkdirSync(path.join(root, 'GTM Tracking Agent'));
    expect(paths.resolveAppFolder(root)).toBe(path.join(root, 'GTM Tracking Agent'));
    expect(existsSync(path.join(root, 'Relay'))).toBe(true);
  });

  it('sigue usando la carpeta anterior si no se puede mover', () => {
    const root = tempRoot();
    mkdirSync(path.join(root, 'Relay'));
    const fs = { existsSync, renameSync: () => { throw new Error('EBUSY'); } };
    expect(paths.resolveAppFolder(root, { fs })).toBe(path.join(root, 'Relay'));
  });

  it('sin datos anteriores usa la carpeta nueva', () => {
    const root = tempRoot();
    expect(paths.resolveAppFolder(root)).toBe(path.join(root, 'GTM Tracking Agent'));
  });
});

describe('base local', () => {
  it('renombra relay.sqlite con sus archivos -wal y -shm', () => {
    const dir = tempRoot();
    for (const suffix of ['', '-wal', '-shm']) writeFileSync(path.join(dir, `relay.sqlite${suffix}`), suffix || 'base');
    expect(paths.migrateLegacyDatabase(dir)).toBe(path.join(dir, 'data.sqlite'));
    expect(readFileSync(path.join(dir, 'data.sqlite'), 'utf8')).toBe('base');
    expect(readFileSync(path.join(dir, 'data.sqlite-wal'), 'utf8')).toBe('-wal');
    expect(existsSync(path.join(dir, 'relay.sqlite'))).toBe(false);
  });

  it('no pisa una base nueva que ya existe', () => {
    const dir = tempRoot();
    writeFileSync(path.join(dir, 'relay.sqlite'), 'vieja');
    writeFileSync(path.join(dir, 'data.sqlite'), 'nueva');
    paths.migrateLegacyDatabase(dir);
    expect(readFileSync(path.join(dir, 'data.sqlite'), 'utf8')).toBe('nueva');
    expect(readFileSync(path.join(dir, 'relay.sqlite'), 'utf8')).toBe('vieja');
  });
});

describe('enlaces de la app', () => {
  const origin = 'https://gtm-agent-equipo-1a2b3c4d.cuenta.workers.dev';
  const token = 'a'.repeat(64);

  it('crea los enlaces con el protocolo nuevo', () => {
    expect(urls.createResetLink(origin, token, 'ana@gmail.com').startsWith('gtm-tracking-agent://reset?')).toBe(true);
  });

  it('sigue abriendo los enlaces ya enviados con el protocolo anterior', () => {
    const legacy = `relay-app://invite?space=${encodeURIComponent(origin)}&token=${token}`;
    expect(urls.parseInvitationLink(legacy)).toMatchObject({ workerUrl: origin, token });
    expect(urls.isAppLink(`relay-app://reset?space=${encodeURIComponent(origin)}&token=${token}&email=ana%40gmail.com`)).toBe(true);
  });

  it('rechaza cualquier otro protocolo', () => {
    expect(urls.isAppLink(`otra-app://invite?space=${encodeURIComponent(origin)}&token=${token}`)).toBe(false);
  });
});

describe('espacios anteriores a la versión 6', () => {
  const meta = load('../../desktop/src/space-meta.cjs');
  const { createSpaceClient } = load('../../desktop/src/space-client.cjs');
  const spaceId = '11111111-2222-4333-8444-555555555555';

  it('reconoce el hash del Propietario hecho con la etiqueta anterior', () => {
    const legacy = meta.ownerEmailHash(spaceId, 'ana@gmail.com', meta.LEGACY.ownerLabel);
    expect(meta.ownerEmailHashMatches(legacy, spaceId, ' Ana@Gmail.com ')).toBe(true);
    expect(meta.ownerEmailHashMatches(meta.ownerEmailHash(spaceId, 'ana@gmail.com'), spaceId, 'ana@gmail.com')).toBe(true);
    expect(meta.ownerEmailHashMatches(legacy, spaceId, 'otra@gmail.com')).toBe(false);
  });

  it('lee la marca de la tabla anterior si la base no tiene la nueva', async () => {
    const run = async (sql: string) => {
      if (sql.includes('gtm_agent_space_meta')) throw Object.assign(new Error('x'), { detail: 'no such table: gtm_agent_space_meta' });
      return [{ marker: 'relay-space', spaceId }];
    };
    expect(await meta.readMetaRow(run)).toMatchObject({ marker: 'relay-space' });
    expect(meta.parseMeta({ marker: 'relay-space', spaceId, ownerEmailHash: 'a'.repeat(64), workerName: 'relay-equipo-1a2b3c4d', step: 'meta_written', state: 'ready' })).not.toBeNull();
  });

  it('sin ninguna de las dos tablas, informa el error de la actual', async () => {
    const run = async (sql: string) => { throw Object.assign(new Error('x'), { detail: `no such table: ${sql.includes('gtm_agent') ? 'gtm_agent_space_meta' : 'relay_space_meta'}` }); };
    await expect(meta.readMetaRow(run)).rejects.toMatchObject({ detail: 'no such table: gtm_agent_space_meta' });
  });

  it('las solicitudes usan el formato anterior con un servicio que todavía no se actualiza, y lo recuerdan', async () => {
    const seen: Array<{ header: string; legacy: boolean }> = [];
    const proofKeys = { createRequestProof: (_a: string, _o: string, _u: string, _m: string, _b: Buffer, { legacy }: { legacy: boolean }) => (legacy ? 'vieja' : 'nueva') };
    const fetchImpl = async (_url: string, init: { headers: Record<string, string> }) => {
      const header = Object.keys(init.headers).find((name) => name.endsWith('Proof'))!;
      seen.push({ header, legacy: init.headers[header] === 'vieja' });
      return new Response(JSON.stringify(header === 'X-Relay-Proof' ? { ok: true } : { error: 'unauthorized' }), { status: header === 'X-Relay-Proof' ? 200 : 401 });
    };
    const client = createSpaceClient({ proofKeys, fetchImpl });
    const origin = 'https://relay-equipo-1a2b3c4d.cuenta.workers.dev';
    await expect(client.request({ accountId: 'a', origin, method: 'GET', path: '/v1/version' })).resolves.toMatchObject({ ok: true });
    await expect(client.request({ accountId: 'a', origin, method: 'GET', path: '/v1/version' })).resolves.toMatchObject({ ok: true });
    expect(seen).toEqual([
      { header: 'X-GTM-Agent-Proof', legacy: false }, { header: 'X-Relay-Proof', legacy: true }, { header: 'X-Relay-Proof', legacy: true },
    ]);
  });

  it('un 401 real se devuelve tal cual tras probar los dos formatos', async () => {
    const proofKeys = { createRequestProof: () => 'p' };
    const fetchImpl = async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    const client = createSpaceClient({ proofKeys, fetchImpl });
    await expect(client.request({ accountId: 'a', origin: 'https://gtm-agent-equipo-1a2b3c4d.cuenta.workers.dev', method: 'GET', path: '/v1/version' }))
      .resolves.toMatchObject({ ok: false, status: 401, error: 'unauthorized' });
  });
});
