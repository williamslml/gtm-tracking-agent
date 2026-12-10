import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app, { type Bindings } from './index.js';
import { createTestD1 } from './testing/d1.js';

const BASE = 'https://gtm-agent-directory.example.workers.dev';
const PEPPER = 'p'.repeat(32);
const EMAIL = 'Persona@Empresa.com';
const DIR_KEY = 'A'.repeat(42) + 'w';
const OTHER_KEY = 'B'.repeat(42) + 'w';
const SPACE = { origin: 'https://relay-space.equipo.workers.dev', name: 'Equipo' };

let database: ReturnType<typeof createTestD1>;
let env: Bindings;
let ipCounter = 0;
let ip: string;

beforeEach(() => {
  database = createTestD1();
  env = { DB: database.db, DIRECTORY_PEPPER: PEPPER };
  ip = `203.0.113.${++ipCounter}`;
});
afterEach(() => {
  vi.useRealTimers();
  database.close();
});

async function post(path: string, body: unknown, from = ip) {
  const response = await app.fetch(new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': from },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }), env);
  const text = await response.text();
  return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
}

const lookup = (email = EMAIL, dirKey = DIR_KEY) => post('/v1/lookup', { email, dirKey });
const register = (extra: Record<string, unknown> = {}) => post('/v1/register', { email: EMAIL, dirKey: DIR_KEY, ...SPACE, ...extra });

describe('registro y búsqueda', () => {
  it('encuentra el espacio registrado, sin importar mayúsculas ni espacios del correo', async () => {
    expect((await register()).status).toBe(204);
    const found = await lookup('  persona@empresa.COM ');
    expect(found.status).toBe(200);
    expect(found.data).toEqual({ spaces: [SPACE] });
    expect(found.headers.get('Cache-Control')).toBe('no-store');
    expect(found.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('actualiza el nombre si se registra dos veces el mismo origen', async () => {
    await register();
    await register({ name: 'Equipo nuevo' });
    expect((await lookup()).data).toEqual({ spaces: [{ origin: SPACE.origin, name: 'Equipo nuevo' }] });
    expect(database.rows('SELECT * FROM entries')).toHaveLength(1);
  });

  it('no devuelve nada con otra clave del directorio para el mismo correo', async () => {
    await register();
    const other = await lookup(EMAIL, OTHER_KEY);
    expect(other).toMatchObject({ status: 200, data: { spaces: [] } });
  });

  it('responde 200 con lista vacía para un correo desconocido', async () => {
    const unknown = await lookup('nadie@empresa.com');
    expect(unknown.status).toBe(200);
    expect(unknown.data).toEqual({ spaces: [] });
  });

  it('quita el espacio al darlo de baja', async () => {
    await register();
    await register({ origin: 'https://otro.workers.dev', name: 'Otro' });
    expect((await post('/v1/unregister', { email: EMAIL, dirKey: DIR_KEY, origin: SPACE.origin })).status).toBe(204);
    expect((await lookup()).data).toEqual({ spaces: [{ origin: 'https://otro.workers.dev', name: 'Otro' }] });
    // Dar de baja algo que no existe responde igual.
    expect((await post('/v1/unregister', { email: EMAIL, dirKey: DIR_KEY, origin: SPACE.origin })).status).toBe(204);
  });

  it('nunca guarda el correo ni la clave del directorio', async () => {
    await register();
    await register({ origin: 'https://otro.workers.dev', name: 'Otro' });
    await lookup();
    const dump = JSON.stringify([...database.rows('SELECT * FROM entries'), ...database.rows('SELECT * FROM attempts')]).toLowerCase();
    expect(dump).not.toContain('persona');
    expect(dump).not.toContain('empresa.com');
    expect(dump).not.toContain(DIR_KEY.toLowerCase());
    for (const row of database.rows<{ lookup: string }>('SELECT lookup FROM entries')) expect(row.lookup).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('validación', () => {
  it.each([
    ['http://gtm-agent.workers.dev'],
    ['https://gtm-agent.workers.dev/v1'],
    ['https://gtm-agent.workers.dev?x=1'],
    ['https://gtm-agent.workers.dev#x'],
    ['https://user:pass@gtm-agent.workers.dev'],
    ['https://GTM-AGENT.workers.dev'],
    ['javascript:alert(1)'],
    [`https://${'a'.repeat(200)}.dev`],
    [''],
    [42],
  ])('rechaza el origen %s', async (origin) => {
    expect(await register({ origin })).toMatchObject({ status: 400, data: { error: 'invalid_origin' } });
  });

  it('acepta el origen con barra final y lo guarda sin ella', async () => {
    expect((await register({ origin: `${SPACE.origin}/` })).status).toBe(204);
    expect((await lookup()).data.spaces[0].origin).toBe(SPACE.origin);
  });

  it('rechaza cuerpos y campos inválidos', async () => {
    expect(await post('/v1/lookup', 'no-json')).toMatchObject({ status: 400, data: { error: 'invalid_request' } });
    expect(await post('/v1/lookup', [1])).toMatchObject({ status: 400, data: { error: 'invalid_request' } });
    expect(await lookup('sin-arroba')).toMatchObject({ status: 400, data: { error: 'invalid_email' } });
    expect(await lookup(`${'a'.repeat(250)}@x.com`)).toMatchObject({ status: 400, data: { error: 'invalid_email' } });
    expect(await lookup(EMAIL, 'corta')).toMatchObject({ status: 400, data: { error: 'invalid_key' } });
    expect(await lookup(EMAIL, `${'A'.repeat(42)}+`)).toMatchObject({ status: 400, data: { error: 'invalid_key' } });
    expect(await register({ name: '' })).toMatchObject({ status: 400, data: { error: 'invalid_name' } });
    expect(await register({ name: 'x'.repeat(81) })).toMatchObject({ status: 400, data: { error: 'invalid_name' } });
    expect(await register({ name: 'a\nb' })).toMatchObject({ status: 400, data: { error: 'invalid_name' } });
    expect(await post('/v1/lookup', { email: EMAIL, dirKey: DIR_KEY, relleno: 'x'.repeat(3000) }))
      .toMatchObject({ status: 413, data: { error: 'payload_too_large' } });
    expect(database.rows('SELECT * FROM entries')).toHaveLength(0);
  });

  it('responde 404 a rutas o métodos desconocidos', async () => {
    const response = await app.fetch(new Request(`${BASE}/v1/lookup`), env);
    expect(response.status).toBe(404);
  });
});

describe('límite por IP', () => {
  it('corta en 30 solicitudes por minuto con 429 try_later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:05Z'));
    // Correos distintos: este caso mide solo el límite por IP, no el freno por correo.
    for (let i = 0; i < 30; i++) expect((await lookup(`persona${i}@empresa.com`)).status).toBe(200);
    const blocked = await lookup();
    expect(blocked).toMatchObject({ status: 429, data: { error: 'try_later' } });
    expect(blocked.data.retryAfterSeconds).toBe(55);
    expect(blocked.headers.get('Retry-After')).toBe('55');
    expect(blocked.headers.get('Cache-Control')).toBe('no-store');
    // Otra IP no queda afectada.
    expect((await lookup(EMAIL, DIR_KEY)).status).toBe(429);
    expect((await post('/v1/lookup', { email: EMAIL, dirKey: DIR_KEY }, '198.51.100.7')).status).toBe(200);

    // Al minuto siguiente vuelve a responder y se limpian los contadores viejos.
    vi.setSystemTime(new Date('2026-12-05T10:02:00Z'));
    expect((await lookup()).status).toBe(200);
    const minutes = database.rows<{ minute: number }>('SELECT minute FROM attempts');
    expect(minutes.every(({ minute }) => minute >= Math.floor(Date.parse('2026-12-05T10:01:00Z') / 60_000))).toBe(true);
  });
});

describe('configuración', () => {
  it.each([[undefined], ['corto']])('responde 503 not_configured sin un secreto válido (%s)', async (pepper) => {
    env.DIRECTORY_PEPPER = pepper;
    expect(await lookup()).toMatchObject({ status: 503, data: { error: 'not_configured' } });
    expect(await register()).toMatchObject({ status: 503, data: { error: 'not_configured' } });
    expect(database.rows('SELECT * FROM entries')).toHaveLength(0);
  });

  it('responde 500 genérico ante un fallo inesperado', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    database.exec('DROP TABLE entries');
    const failed = await lookup();
    expect(failed).toMatchObject({ status: 500, data: { error: 'internal_error' } });
    expect(JSON.stringify(failed.data)).not.toContain('entries');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('persona');
    spy.mockRestore();
  });
});

describe('freno por correo en la búsqueda', () => {
  it('tras 5 búsquedas sin resultado bloquea, exista o no el correo, y responde igual', async () => {
    await register();
    for (const email of [EMAIL, 'nadie@empresa.com']) {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await lookup(email, OTHER_KEY)).status);
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    }
  });

  it('una búsqueda con la clave correcta limpia los fallos', async () => {
    await register();
    for (let i = 0; i < 4; i++) await lookup(EMAIL, OTHER_KEY);
    expect((await lookup()).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await lookup(EMAIL, OTHER_KEY)).status).toBe(200);
  });

  it('registrar con cualquier clave no limpia los fallos (si no, el freno se saltaría)', async () => {
    for (let i = 0; i < 4; i++) await lookup(EMAIL, OTHER_KEY);
    // Registrar no exige conocer la contraseña: cualquiera puede hacerlo con una clave inventada.
    expect((await register({ dirKey: 'C'.repeat(42) + 'w' })).status).toBe(204);
    expect((await lookup(EMAIL, OTHER_KEY)).status).toBe(200);
    expect((await lookup(EMAIL, OTHER_KEY)).status).toBe(429);
  });

  it('no guarda el correo ni la IP en claro', async () => {
    await lookup('secreto@empresa.com', OTHER_KEY);
    const rows = JSON.stringify([
      database.rows('SELECT * FROM lookup_failures'),
      database.rows('SELECT * FROM lookup_ip_failures'),
      database.rows('SELECT * FROM attempts'),
    ]);
    expect(rows).not.toContain('secreto');
    expect(rows).not.toContain(ip);
    expect(rows).not.toContain('203.0.113');
  });

  it('quien prueba claves desde otra red no deja fuera a la persona', async () => {
    await register();
    for (let i = 0; i < 8; i++) await post('/v1/lookup', { email: EMAIL, dirKey: OTHER_KEY }, '198.51.100.9');
    expect((await post('/v1/lookup', { email: EMAIL, dirKey: DIR_KEY }, '198.51.100.9')).status).toBe(429);
    const own = await lookup();
    expect(own).toMatchObject({ status: 200, data: { spaces: [SPACE] } });
    // El acierto no libera a la otra red.
    expect((await post('/v1/lookup', { email: EMAIL, dirKey: OTHER_KEY }, '198.51.100.9')).status).toBe(429);
  });

  it('desde muchas IP, el tope del correo bloquea desde el fallo 20 y nunca más de 15 minutos', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const now = Math.floor(Date.now() / 1000);
    await register();
    for (let i = 1; i <= 20; i++) expect((await post('/v1/lookup', { email: EMAIL, dirKey: OTHER_KEY }, `198.51.100.${i}`)).status).toBe(200);
    const blocked = await lookup();
    expect(blocked).toMatchObject({ status: 429, data: { error: 'try_later', retryAfterSeconds: 60 } });
    const cap = () => database.rows<{ locked_until: number }>('SELECT locked_until FROM lookup_failures')[0]!.locked_until - now;
    for (let i = 21; i <= 30; i++) {
      database.exec('UPDATE lookup_failures SET locked_until = 0');
      await post('/v1/lookup', { email: EMAIL, dirKey: OTHER_KEY }, `198.51.100.${i}`);
    }
    expect(cap()).toBe(15 * 60);
  });
});

describe('normalización del correo', () => {
  it('es la misma que en el escritorio: NFC, minúsculas y dominio en ASCII', async () => {
    expect((await register({ email: 'José@Bücher.DE' })).status).toBe(204);
    expect((await lookup(' josé@xn--bcher-kva.de ')).data).toEqual({ spaces: [SPACE] });
    expect(await lookup('x@empresa')).toMatchObject({ status: 400, data: { error: 'invalid_email' } });
  });
});
