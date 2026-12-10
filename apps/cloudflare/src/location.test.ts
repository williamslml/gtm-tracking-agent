import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workerNameMatchesHost } from './routes/location.js';
import { createTestSpace, type TestSpace } from './testing/space.js';

let space: TestSpace;
beforeEach(() => { space = createTestSpace(); });
afterEach(() => space.close());

const LOCATION = {
  cloudflareAccountId: 'a'.repeat(32),
  workerName: 'gtm-agent-test',
  databaseName: 'gtm-agent-test',
  databaseId: '11111111-2222-4333-8444-555555555555',
};

describe('ubicación del espacio en Cloudflare', () => {
  it('quien organiza la guarda y la lee; empieza vacía', async () => {
    const owner = await space.owner();
    expect(await owner.request('GET', '/v1/space/location')).toMatchObject({ status: 200, data: { location: null } });

    expect(await owner.request('PUT', '/v1/space/location', LOCATION)).toMatchObject({ status: 200, data: { location: LOCATION } });
    const saved = await owner.request('GET', '/v1/space/location');
    expect(saved.data).toMatchObject({ location: LOCATION });

    // Guardar lo mismo no repite la auditoría.
    await owner.request('PUT', '/v1/space/location', LOCATION);
    const audits = space.database.rows<{ total: number }>(`SELECT COUNT(*) AS total FROM audit_events WHERE action = 'space.location_saved'`)[0]!;
    expect(audits.total).toBe(1);
  });

  it('nadie más la lee ni la cambia', async () => {
    const owner = await space.owner();
    await owner.request('PUT', '/v1/space/location', LOCATION);
    const member = await space.member(owner);
    expect(await member.request('GET', '/v1/space/location')).toMatchObject({ status: 403, error: 'owner_required' });
    expect(await member.request('PUT', '/v1/space/location', { ...LOCATION, databaseId: 'b'.repeat(32) })).toMatchObject({ status: 403 });
    expect(await space.device('uid-extraño').request('GET', '/v1/space/location')).toMatchObject({ status: 401 });
  });

  it('valida cada dato y rechaza un Worker que no es este', async () => {
    const owner = await space.owner();
    for (const change of [{ cloudflareAccountId: 'no-es-una-cuenta' }, { workerName: 'otro; DROP' }, { databaseId: '' }, { databaseName: undefined }]) {
      expect(await owner.request('PUT', '/v1/space/location', { ...LOCATION, ...change })).toMatchObject({ status: 400, error: 'invalid_location' });
    }
    expect(await owner.request('PUT', '/v1/space/location', { ...LOCATION, workerName: 'gtm-agent-otro' }))
      .toMatchObject({ status: 400, error: 'location_mismatch' });
  });

  it('no acepta ni guarda secretos: solo las cuatro columnas de ubicación', async () => {
    const owner = await space.owner();
    await owner.request('PUT', '/v1/space/location', { ...LOCATION, apiToken: 'secreto', PASSWORD_PEPPER: 'PPPP' });
    const columns = space.database.rows<{ name: string }>('PRAGMA table_info(space_location)').map((column) => column.name);
    expect(columns).toEqual(['id', 'cloudflare_account_id', 'worker_name', 'database_name', 'database_id', 'updated_at', 'updated_by']);
    expect(JSON.stringify(space.database.rows('SELECT * FROM space_location'))).not.toMatch(/secreto|PPPP/);
  });

  it('el nombre del Worker tiene que coincidir con su dominio de workers.dev', () => {
    expect(workerNameMatchesHost('gtm-agent-equipo', 'gtm-agent-equipo.cuenta.workers.dev')).toBe(true);
    expect(workerNameMatchesHost('gtm-agent-equipo', 'gtm-agent-otro.cuenta.workers.dev')).toBe(false);
    expect(workerNameMatchesHost('gtm-agent-equipo', 'gtm-agent-equipo-2.cuenta.workers.dev')).toBe(false);
    expect(workerNameMatchesHost('gtm-agent-equipo', 'espacio.empresa.com')).toBe(true);
  });
});
