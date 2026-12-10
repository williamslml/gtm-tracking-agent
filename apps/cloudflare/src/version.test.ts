import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import release from './release.json';
import { migrationNumber, SCHEMA_VERSION, WORKER_VERSION } from './routes/version.js';
import { createTestSpace, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

describe('versión del espacio', () => {
  it('el esquema declarado es la última migración del repositorio', () => {
    const numbers = readdirSync(new URL('../migrations/', import.meta.url))
      .filter((name) => name.endsWith('.sql')).map((name) => migrationNumber(name));
    expect(numbers.every((value) => value !== null)).toBe(true);
    // Numeración continua desde 1: Wrangler las aplica en orden de nombre.
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    expect(SCHEMA_VERSION).toBe(Math.max(...(numbers as number[])));
    expect(release.workerVersion).toBe(WORKER_VERSION);
  });

  it('lee el nombre de una migración', () => {
    expect(migrationNumber('0003_private_chats')).toBe(3);
    expect(migrationNumber('0012_algo.sql')).toBe(12);
    expect(migrationNumber('x_0003')).toBeNull();
  });

  it('informa versión, esquema aplicado y quién organiza, sin secretos', async () => {
    const owner = await space.owner();
    const member = await space.member(owner);
    space.database.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
    for (const name of ['0001_space_schema.sql', '0002_accounts.sql']) space.database.exec('INSERT INTO d1_migrations (name) VALUES (?)', name);

    const result = await member.request('GET', '/v1/version');
    expect(result.status).toBe(200);
    expect(result.data).toEqual({
      workerVersion: WORKER_VERSION,
      schemaVersion: SCHEMA_VERSION,
      appliedSchemaVersion: 2,
      compatibleFrom: Math.max(1, WORKER_VERSION - 1),
      role: 'member',
      owner: { email: 'organiza@example.com', displayName: 'Organizadora' },
      sdk: null,
    });
    expect(JSON.stringify(result.data)).not.toMatch(/PPPP|SSSS/);
  });

  it('informa la versión del SDK que anotó el escritorio, sin secretos', async () => {
    const owner = await space.owner();
    space.database.exec(
      'INSERT INTO gtm_agent_sdk_install (id, version, source, manifest_sha256, installed_at) VALUES (1, ?, ?, ?, ?)',
      '1.2.5', 'release', 'a'.repeat(64), 1700000000
    );
    const result = await owner.request('GET', '/v1/version');
    expect(result.data.sdk).toEqual({ version: '1.2.5', source: 'release', installedAt: 1700000000, path: '/sdk/v1/tracking-sdk.js' });
    expect(JSON.stringify(result.data)).not.toContain('a'.repeat(64));
  });

  it('rechaza anotar un origen o una versión inválidos del SDK', () => {
    const insert = (version: string, source: string) =>
      space.database.exec('INSERT INTO gtm_agent_sdk_install (id, version, source, manifest_sha256, installed_at) VALUES (1, ?, ?, ?, 1)', version, source, 'b'.repeat(64));
    expect(() => insert('1.2.5', 'central')).toThrow();
    expect(() => insert('1', 'bundled')).toThrow();
  });

  it('sin la tabla de Wrangler informa el esquema como desconocido', async () => {
    const owner = await space.owner();
    const result = await owner.request('GET', '/v1/version');
    expect(result.data).toMatchObject({ appliedSchemaVersion: null, role: 'owner' });
  });

  it('exige un dispositivo registrado', async () => {
    expect(await space.device('uid-extraño').request('GET', '/v1/version')).toMatchObject({ status: 401 });
  });
});
