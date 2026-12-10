import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, WORKER_VERSION } from './routes/version.js';
import { createTestSpace, type TestSpace } from './testing/space.js';

const numbers = readdirSync(new URL('../migrations/', import.meta.url)).filter((name) => name.endsWith('.sql')).map((name) => Number(name.slice(0, 4))).sort((a, b) => a - b);
const PREVIOUS_SCHEMA = numbers.at(-2)!;
const SPACE_ID = '9f0c3c2e-6a52-4f4e-9d0d-8a3f1f2b7c11';
const OWNER_HASH = 'a'.repeat(64);

let space: TestSpace;
afterEach(() => space?.close());

const get = (path: string) => space.send(new Request(`https://gtm-agent-test.team.workers.dev${path}`));

describe('GET /gtm-agent-space', () => {
  it('responde sin credenciales con la marca, las versiones y el estado', async () => {
    space = createTestSpace();
    const response = await get('/gtm-agent-space');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      marker: 'gtm-agent-space', protocol: 1, spaceId: null, state: 'unknown', step: null, bootstrapped: false,
      workerVersion: WORKER_VERSION, schemaVersion: SCHEMA_VERSION, appliedSchemaVersion: null,
    });
  });

  it('informa el paso de creación guardado en la marca', async () => {
    space = createTestSpace();
    space.database.exec(`INSERT INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_version, schema_version, state, step, created_at, updated_at)
      VALUES (1, 'gtm-agent-space', ?, ?, 'Equipo secreto', 'gtm-agent-equipo-1a2b3c4d', 3, 7, 'creating', 'worker_deployed', 1, 1)`, SPACE_ID, OWNER_HASH);
    expect(await (await get('/gtm-agent-space')).json()).toMatchObject({ spaceId: SPACE_ID, state: 'creating', step: 'worker_deployed', bootstrapped: false });
  });

  it('tras el alta el estado es listo, y nunca expone el nombre, el correo ni el hash', async () => {
    space = createTestSpace();
    space.database.exec(`INSERT INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_version, schema_version, state, step, created_at, updated_at)
      VALUES (1, 'gtm-agent-space', ?, ?, 'Equipo secreto', 'gtm-agent-equipo-1a2b3c4d', 3, 7, 'awaiting_setup', 'bootstrap_pending', 1, 1)`, SPACE_ID, OWNER_HASH);
    await space.owner();
    const text = await (await get('/gtm-agent-space')).text();
    expect(JSON.parse(text)).toMatchObject({ state: 'ready', bootstrapped: true });
    expect(text).not.toMatch(/Equipo secreto|organiza@example\.com|aaaaaaaa|PPPP|SSSS|gtm-agent-equipo/);
  });

  it('la marca solo admite el marcador, el UUID y el hash esperados', () => {
    space = createTestSpace();
    const insert = (marker: string, id: string, hash: string) => () => space.database.exec(
      `INSERT INTO gtm_agent_space_meta (id, marker, space_id, owner_email_hash, name, worker_name, worker_version, schema_version, state, step, created_at, updated_at)
       VALUES (1, ?, ?, ?, 'x', 'w', 1, 1, 'creating', 'preparing', 1, 1)`, marker, id, hash);
    expect(insert('otra', SPACE_ID, OWNER_HASH)).toThrow();
    expect(insert('gtm-agent-space', 'corto', OWNER_HASH)).toThrow();
    expect(insert('gtm-agent-space', SPACE_ID, 'corto')).toThrow();
  });

  it('en un espacio anterior (sin la migración de la marca) también responde', async () => {
    space = createTestSpace({ schemaUpTo: PREVIOUS_SCHEMA });
    await space.owner();
    expect(await (await get('/gtm-agent-space')).json()).toMatchObject({ marker: 'gtm-agent-space', spaceId: null, state: 'ready', step: null, bootstrapped: true });
  });

  it('solo acepta GET', async () => {
    space = createTestSpace();
    const response = await space.send(new Request('https://gtm-agent-test.team.workers.dev/gtm-agent-space', { method: 'POST' }));
    expect(response.status).toBe(404);
  });
});
