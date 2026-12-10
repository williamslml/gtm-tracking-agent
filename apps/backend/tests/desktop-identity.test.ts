/**
 * Cuenta de escritorio (apps/desktop/src/identity-*.cjs): derivación de claves,
 * regla de correo, token local verificado por el backend y flujos con un
 * directorio y espacios simulados.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDesktopKeyCache, verifyDesktopToken } from '../src/lib/desktop-token.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const crypto: any = load('../../desktop/src/identity-crypto.cjs');
const { createIdentityStore }: any = load('../../desktop/src/identity-store.cjs');
const { createIdentityService }: any = load('../../desktop/src/identity-service.cjs');
const { createResetLink, parseResetLink, isAppLink }: any = load('../../desktop/src/space-url.cjs');
/* eslint-enable @typescript-eslint/no-explicit-any */

const ORIGIN = 'https://gtm-agent-equipo.cuenta.workers.dev';
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8'),
};

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-cuenta-'));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});
beforeEach(() => {
  resetDesktopKeyCache();
  vi.unstubAllEnvs();
});

describe('derivación de claves', () => {
  it('es determinista y depende del correo y la contraseña', () => {
    const master = crypto.deriveMaster('persona@empresa.com', 'contraseña-larga');
    expect(master).toHaveLength(32);
    expect(crypto.deriveMaster('persona@empresa.com', 'contraseña-larga').equals(master)).toBe(true);
    expect(crypto.deriveMaster('otra@empresa.com', 'contraseña-larga').equals(master)).toBe(false);
    expect(crypto.deriveMaster('persona@empresa.com', 'contraseña-larg0').equals(master)).toBe(false);
  });

  it('da una clave distinta por espacio y otra para el directorio', () => {
    const master = crypto.deriveMaster('persona@empresa.com', 'contraseña-larga');
    const first = crypto.spaceKeyFor(master, ORIGIN);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(crypto.spaceKeyFor(master, `${ORIGIN}/`)).toBe(first);
    expect(crypto.spaceKeyFor(master, 'https://otro.cuenta.workers.dev')).not.toBe(first);
    expect(crypto.directoryKeyFor(master)).not.toBe(first);
    expect(crypto.accountIdFor('persona@empresa.com')).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('regla de correo y contraseña', () => {
  it.each([
    ['persona@gmail.com', null],
    ['persona@googlemail.com', null],
    ['persona@empresa.com.pe', null],
    ['persona@outlook.com', 'email_domain_not_allowed'],
    ['persona@hotmail.com', 'email_domain_not_allowed'],
    ['persona@proton.me', 'email_domain_not_allowed'],
    ['persona@hotmail.es', 'email_domain_not_allowed'],
    ['persona@yahoo.com.mx', 'email_domain_not_allowed'],
    ['persona@mail.yahoo.com', 'email_domain_not_allowed'],
    ['sin-arroba', 'invalid_email'],
  ])('%s → %s', (email, expected) => {
    expect(crypto.emailProblem(email)).toBe(expected);
  });

  it('normaliza igual que el espacio y el directorio, y la clave sale igual', () => {
    expect(crypto.normalizeEmail(' José@Bücher.DE ')).toBe('josé@xn--bcher-kva.de');
    expect(crypto.normalizeEmail('x@empresa')).toBe('');
    const master = crypto.deriveMaster(crypto.normalizeEmail('JOSÉ@bücher.de'), 'contraseña-larga');
    expect(master.equals(crypto.deriveMaster('josé@xn--bcher-kva.de', 'contraseña-larga'))).toBe(true);
  });

  it('borra una clave en memoria', () => {
    const key = Buffer.from([1, 2, 3]);
    crypto.wipe(key);
    expect([...key]).toEqual([0, 0, 0]);
  });

  it('exige al menos 10 caracteres', () => {
    expect(crypto.passwordProblem('123456789')).toBe('password_too_short');
    expect(crypto.passwordProblem('1234567890')).toBeNull();
    expect(crypto.passwordProblem(undefined)).toBe('invalid_password');
  });
});

describe('token local', () => {
  it('el token del proceso principal lo acepta el backend', async () => {
    const store = createIdentityStore({ dataDirectory: directory, safeStorage });
    store.ensureSigningKey();
    vi.stubEnv('GTM_AGENT_DATA_DIR', directory);
    const identity = await verifyDesktopToken(store.createToken({ email: 'persona@empresa.com', displayName: 'Persona' }));
    expect(identity).toEqual({ accountId: crypto.accountIdFor('persona@empresa.com'), email: 'persona@empresa.com', name: 'Persona' });
  });

  it('al cerrar sesión se borran las claves y el token deja de valer', async () => {
    const store = createIdentityStore({ dataDirectory: directory, safeStorage });
    const token = store.createToken({ email: 'persona@empresa.com', displayName: null });
    store.clearSigningKey();
    vi.stubEnv('GTM_AGENT_DATA_DIR', directory);
    await expect(verifyDesktopToken(token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('enlace para restablecer la contraseña', () => {
  it('lleva el espacio, el token y el correo', () => {
    const link = createResetLink(ORIGIN, 'a'.repeat(64), 'persona@empresa.com');
    expect(link.startsWith('gtm-tracking-agent://reset?')).toBe(true);
    expect(parseResetLink(link)).toEqual({ workerUrl: ORIGIN, token: 'a'.repeat(64), email: 'persona@empresa.com' });
    expect(isAppLink(link)).toBe(true);
    expect(isAppLink(`relay-app://reset?space=${encodeURIComponent(ORIGIN)}&token=${'a'.repeat(64)}`)).toBe(false);
  });
});

describe('inicio de sesión', () => {
  function setup({ lookup = { ok: true, spaces: [{ origin: ORIGIN, name: 'Equipo' }] }, login }: {
    lookup?: object;
    login: (input: { email: string; key: string }) => object;
  }) {
    const folder = path.join(directory, `servicio-${Math.random().toString(36).slice(2)}`);
    const accounts = {
      lookup: vi.fn(async (_input: { email: string; dirKey: string }) => lookup),
      register: vi.fn(async () => ({ ok: true })),
      unregister: vi.fn(async () => ({ ok: true })),
    };
    const local = new Map<string, unknown[]>();
    const spaces = {
      login: vi.fn(async (_id: string, input: { workerUrl: string; email: string; key: string }) => login(input)),
      removeThisDevice: vi.fn(async () => {}),
      hasDevice: vi.fn(() => false),
      updateCredential: vi.fn(async () => ({ ok: true, changed: true })),
      forgetRemoved: vi.fn(),
    };
    const localSpaces = { list: (id: string) => local.get(id) ?? [], clear: (id: string) => local.delete(id), remove: () => {} };
    const store = createIdentityStore({ dataDirectory: folder, safeStorage });
    return { service: createIdentityService({ store, accounts, spaces, localSpaces }), accounts, spaces, store, localSpaces };
  }

  const okLogin = () => ({
    ok: true, space: { key: 'k', workerUrl: ORIGIN, name: 'Equipo', role: 'member' },
    member: { email: 'persona@empresa.com', displayName: 'Persona' },
  });

  it('entra con un espacio del directorio y guarda la sesión sin secretos', async () => {
    const { service, spaces, store } = setup({ login: okLogin });
    expect(await service.signIn({ email: ' Persona@Empresa.com ', password: 'contraseña-larga' })).toEqual({ ok: true, spaces: 1 });
    const master = crypto.deriveMaster('persona@empresa.com', 'contraseña-larga');
    expect(spaces.login.mock.calls[0]![1]).toEqual({ workerUrl: ORIGIN, email: 'persona@empresa.com', key: crypto.spaceKeyFor(master, ORIGIN) });
    expect(service.session()).toEqual({ account: { email: 'persona@empresa.com', displayName: 'Persona', remember: true }, unlocked: true });
    expect(store.readAccount()).toEqual({ email: 'persona@empresa.com', displayName: 'Persona', remember: true });
    expect(typeof service.token()).toBe('string');
  });

  it('sin espacios o con la clave equivocada responde invalid_credentials', async () => {
    expect(await setup({ lookup: { ok: true, spaces: [] }, login: okLogin }).service
      .signIn({ email: 'persona@empresa.com', password: 'contraseña-larga' })).toEqual({ ok: false, error: 'invalid_credentials' });
    const wrong = setup({ login: () => ({ ok: false, status: 401, error: 'invalid_credentials' }) });
    expect(await wrong.service.signIn({ email: 'persona@empresa.com', password: 'contraseña-larga' }))
      .toEqual({ ok: false, error: 'invalid_credentials' });
    expect(wrong.service.session()).toEqual({ account: null, unlocked: false });
  });

  it('informa el bloqueo temporal, la falta de red y los correos no permitidos', async () => {
    const locked = setup({ login: () => ({ ok: false, status: 429, error: 'try_later', retryAfterSeconds: 60 }) });
    expect(await locked.service.signIn({ email: 'persona@empresa.com', password: 'contraseña-larga' }))
      .toEqual({ ok: false, error: 'try_later', retryAfterSeconds: 60 });
    const offline = setup({ lookup: { ok: false, error: 'network_error' }, login: okLogin });
    expect(await offline.service.signIn({ email: 'persona@empresa.com', password: 'contraseña-larga' }))
      .toEqual({ ok: false, error: 'network_error' });
    expect(await offline.service.signIn({ email: 'persona@outlook.com', password: 'contraseña-larga' }))
      .toEqual({ ok: false, error: 'email_domain_not_allowed' });
    expect(offline.spaces.login).not.toHaveBeenCalled();
  });

  it('desbloquear sin espacios conocidos exige que el directorio responda', async () => {
    const offline = setup({ lookup: { ok: true, spaces: [] }, login: okLogin });
    expect(await offline.service.signUp({ email: 'nueva@empresa.com', password: 'contraseña-larga' })).toEqual({ ok: true });
    offline.accounts.lookup.mockResolvedValue({ ok: false, error: 'network_error' } as never);
    // Al reabrir la app la clave ya no está en memoria.
    const reopened = createIdentityService({ store: offline.store, accounts: offline.accounts, spaces: offline.spaces, localSpaces: offline.localSpaces });
    expect(reopened.session().unlocked).toBe(false);
    expect(await reopened.unlock({ password: 'otra-contraseña' })).toEqual({ ok: false, error: 'network_error' });
    expect(reopened.session().unlocked).toBe(false);
    // Con el directorio respondiendo y sin espacios, la cuenta todavía no existe fuera de este equipo.
    offline.accounts.lookup.mockResolvedValue({ ok: true, spaces: [] } as never);
    expect(await reopened.unlock({ password: 'contraseña-larga' })).toEqual({ ok: true });
  });

  it('crear cuenta exige el largo mínimo; cerrar sesión borra todo', async () => {
    const { service, store } = setup({ lookup: { ok: true, spaces: [] }, login: okLogin });
    expect(await service.signUp({ email: 'nueva@empresa.com', password: 'corta' })).toEqual({ ok: false, error: 'password_too_short' });
    expect(await service.signUp({ email: 'nueva@empresa.com', password: 'contraseña-larga' })).toEqual({ ok: true });
    expect(service.session()).toEqual({ account: { email: 'nueva@empresa.com', displayName: null, remember: true }, unlocked: true });
    await service.signOut();
    expect(service.session()).toEqual({ account: null, unlocked: false });
    expect(store.readAccount()).toBeNull();
    expect(() => service.token()).toThrow('Inicia sesión');
  });
});

describe('cuenta en varios espacios', () => {
  const OTHER = 'https://gtm-agent-otro.cuenta.workers.dev';
  const EMAIL = 'persona@empresa.com';
  const NEW_PASSWORD = 'contraseña-nueva';
  const OLD_PASSWORD = 'contraseña-vieja';
  const master = (password: string) => crypto.deriveMaster(EMAIL, password);
  const keyIn = (password: string, origin: string) => crypto.spaceKeyFor(master(password), origin);
  const dirKey = (password: string) => crypto.directoryKeyFor(master(password));
  const nameOf = (origin: string) => `Espacio ${new URL(origin).hostname.split('.')[0]}`;

  /** Espacios que aceptan una clave cada uno; `devices` indica dónde este equipo tiene sesión. */
  function world({ accepted, devices = [], directory = {}, removed = [] }: {
    accepted: Record<string, string>; devices?: string[]; directory?: Record<string, string[]>; removed?: string[];
  }) {
    const folder = path.join(directory_, `varios-${Math.random().toString(36).slice(2)}`);
    const store = createIdentityStore({ dataDirectory: folder, safeStorage });
    const local: Array<{ key: string; workerUrl: string; name: string; role: string }> = [];
    const save = (workerUrl: string) => {
      if (!local.some((item) => item.workerUrl === workerUrl)) local.push({ key: workerUrl, workerUrl, name: nameOf(workerUrl), role: 'member' });
    };
    for (const origin of devices) save(origin);
    const entries = new Map(Object.entries(directory).map(([password, origins]) => [dirKey(password), new Set(origins)]));
    const notices: Record<string, unknown[]> = {};
    /** Espacios donde este equipo entró hace poco (el espacio lo admite como prueba durante 10 minutos). */
    const recent = new Set<string>();
    const accounts = {
      lookup: vi.fn(async ({ dirKey: key }: { dirKey: string }) => ({
        ok: true, spaces: [...(entries.get(key) ?? [])].map((origin) => ({ origin, name: nameOf(origin) })),
      })),
      register: vi.fn(async ({ dirKey: key, origin }: { dirKey: string; origin: string }) => {
        if (!entries.has(key)) entries.set(key, new Set());
        entries.get(key)!.add(origin);
        return { ok: true };
      }),
      unregister: vi.fn(async ({ dirKey: key, origin }: { dirKey: string; origin: string }) => {
        entries.get(key)?.delete(origin);
        return { ok: true };
      }),
    };
    const space = (origin: string) => ({ key: origin, workerUrl: origin, name: nameOf(origin), role: 'member' });
    const spaces = {
      login: vi.fn(async (_id: string, input: { workerUrl: string; key: string }) => {
        if (removed.includes(input.workerUrl) && accepted[input.workerUrl] === input.key) return { ok: false, status: 403, error: 'access_revoked' };
        if (accepted[input.workerUrl] !== input.key) return { ok: false, status: 401, error: 'invalid_credentials' };
        save(input.workerUrl);
        if (!devices.includes(input.workerUrl)) devices.push(input.workerUrl);
        recent.add(input.workerUrl);
        return { ok: true, space: space(input.workerUrl), member: { email: EMAIL, displayName: 'Persona' }, notices: notices[input.workerUrl] ?? [] };
      }),
      resetPassword: vi.fn(async (_id: string, input: { workerUrl: string; key: string }) => {
        accepted[input.workerUrl] = input.key;
        save(input.workerUrl);
        return { ok: true, space: space(input.workerUrl), member: { email: EMAIL, displayName: 'Persona' },
          notices: [{ id: 'propio', kind: 'password_reset', createdAt: 1, thisDevice: true, by: { email: 'jefa@empresa.com', displayName: 'Jefa' } }] };
      }),
      hasDevice: vi.fn((_id: string, origin: string) => devices.includes(origin)),
      // Como el espacio: exige la clave actual o que este dispositivo haya entrado hace poco.
      updateCredential: vi.fn(async (_id: string, origin: string, key: string, currentKey: string | null = null) => {
        if (!devices.includes(origin)) return { ok: false, error: 'unauthorized' };
        if (currentKey !== null ? currentKey !== accepted[origin] : !recent.has(origin)) {
          return { ok: false, error: currentKey !== null ? 'invalid_credentials' : 'reauthentication_required' };
        }
        const changed = accepted[origin] !== key;
        accepted[origin] = key;
        return { ok: true, changed };
      }),
      forgetRemoved: vi.fn((_id: string, origin: string) => {
        const index = local.findIndex((item) => item.workerUrl === origin);
        if (index >= 0) local.splice(index, 1);
      }),
      leave: vi.fn(async (_id: string, key: string) => ({ ok: true, workerUrl: key })),
      removeThisDevice: vi.fn(async () => {}),
    };
    const localSpaces = { list: () => [...local], clear: () => { local.length = 0; }, remove: () => {} };
    const service = createIdentityService({ store, accounts, spaces, localSpaces });
    return { service, accounts, spaces, store, accepted, entries, notices, local };
  }
  let directory_: string;
  beforeAll(async () => { directory_ = await mkdtemp(path.join(os.tmpdir(), 'gtm-agent-varios-')); });
  afterAll(async () => { await rm(directory_, { recursive: true, force: true }); });

  it('tras restablecer en un espacio, lleva la contraseña a los demás de este equipo y ordena el directorio', async () => {
    const w = world({
      accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN), [OTHER]: keyIn(OLD_PASSWORD, OTHER) },
      devices: [ORIGIN, OTHER], directory: { [OLD_PASSWORD]: [ORIGIN, OTHER] },
    });
    expect((await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD })).ok).toBe(true);
    const link = createResetLink(ORIGIN, 'a'.repeat(64), EMAIL);
    expect((await w.service.resetPassword({ link, password: NEW_PASSWORD })).ok).toBe(true);
    // Tenía la anterior en memoria: la clave actual del otro espacio va como prueba.
    expect(w.spaces.updateCredential).toHaveBeenCalledWith(expect.any(String), OTHER, keyIn(NEW_PASSWORD, OTHER), keyIn(OLD_PASSWORD, OTHER));
    expect(w.accepted[OTHER]).toBe(keyIn(NEW_PASSWORD, OTHER));
    // El directorio ya no apunta con la clave anterior y sí con la nueva.
    expect([...(w.entries.get(dirKey(OLD_PASSWORD)) ?? [])]).toEqual([]);
    expect([...w.entries.get(dirKey(NEW_PASSWORD))!].sort()).toEqual([ORIGIN, OTHER].sort());
    // El aviso del restablecimiento lo hizo este equipo: no se muestra.
    expect(w.service.notices()).toEqual({ notices: [], passwordStatus: { updated: [{ name: nameOf(OTHER) }], stale: [] } });
  });

  it('al entrar con la contraseña nueva, un dispositivo que no entró hace poco no basta: el espacio queda pendiente', async () => {
    const w = world({
      accepted: { [ORIGIN]: keyIn(NEW_PASSWORD, ORIGIN), [OTHER]: keyIn(OLD_PASSWORD, OTHER) },
      devices: [OTHER], directory: { [NEW_PASSWORD]: [ORIGIN], [OLD_PASSWORD]: [ORIGIN, OTHER] },
    });
    expect(await w.service.signIn({ email: EMAIL, password: NEW_PASSWORD })).toEqual({ ok: true, spaces: 1 });
    expect(w.spaces.updateCredential).toHaveBeenCalledWith(expect.any(String), OTHER, keyIn(NEW_PASSWORD, OTHER), null);
    expect(w.accepted[OTHER]).toBe(keyIn(OLD_PASSWORD, OTHER));
    expect(w.service.notices().passwordStatus).toEqual({ updated: [], stale: [{ name: nameOf(OTHER) }] });
    // Con la anterior se resuelve, enviando la clave actual del espacio como prueba.
    expect(await w.service.updateOldPassword({ password: OLD_PASSWORD })).toEqual({ ok: true, updated: 1, stale: 0 });
    expect(w.spaces.updateCredential).toHaveBeenLastCalledWith(expect.any(String), OTHER, keyIn(NEW_PASSWORD, OTHER), keyIn(OLD_PASSWORD, OTHER));
    expect(w.accepted[OTHER]).toBe(keyIn(NEW_PASSWORD, OTHER));
  });

  it('con una contraseña equivocada no cambia nada en ningún espacio', async () => {
    const w = world({ accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN) }, devices: [ORIGIN], directory: { [OLD_PASSWORD]: [ORIGIN] } });
    expect(await w.service.signIn({ email: EMAIL, password: 'otra-contraseña' })).toEqual({ ok: false, error: 'invalid_credentials' });
    expect(w.spaces.updateCredential).not.toHaveBeenCalled();
  });

  it('resuelve con la contraseña anterior los espacios que siguen con ella', async () => {
    const w = world({
      accepted: { [ORIGIN]: keyIn(NEW_PASSWORD, ORIGIN), [OTHER]: keyIn(OLD_PASSWORD, OTHER) },
      directory: { [NEW_PASSWORD]: [ORIGIN], [OLD_PASSWORD]: [ORIGIN, OTHER] },
    });
    expect((await w.service.signIn({ email: EMAIL, password: NEW_PASSWORD })).ok).toBe(true);
    expect(await w.service.updateOldPassword({ password: 'no-es-esta-1' })).toEqual({ ok: false, error: 'invalid_credentials' });
    expect(await w.service.updateOldPassword({ password: NEW_PASSWORD })).toEqual({ ok: false, error: 'same_password' });
    expect(await w.service.updateOldPassword({ password: OLD_PASSWORD })).toEqual({ ok: true, updated: 1, stale: 0 });
    expect(w.accepted[OTHER]).toBe(keyIn(NEW_PASSWORD, OTHER));
    expect([...(w.entries.get(dirKey(OLD_PASSWORD)) ?? [])]).toEqual([]);
    expect([...w.entries.get(dirKey(NEW_PASSWORD))!].sort()).toEqual([ORIGIN, OTHER].sort());
  });

  it('un espacio que rechaza la nueva y donde este equipo no tiene sesión queda pendiente con su nombre', async () => {
    const w = world({
      accepted: { [ORIGIN]: keyIn(NEW_PASSWORD, ORIGIN), [OTHER]: keyIn(OLD_PASSWORD, OTHER) },
      directory: { [NEW_PASSWORD]: [ORIGIN, OTHER] },
    });
    expect((await w.service.signIn({ email: EMAIL, password: NEW_PASSWORD })).ok).toBe(true);
    expect(w.service.notices().passwordStatus.stale).toEqual([{ name: nameOf(OTHER) }]);
    // Seguir pendiente no se descarta con «Entendido».
    await w.service.dismissNotices();
    expect(w.service.notices().passwordStatus.stale).toEqual([{ name: nameOf(OTHER) }]);
  });

  it('un espacio que retiró a la persona se quita de este equipo y del directorio', async () => {
    const w = world({
      accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN), [OTHER]: keyIn(OLD_PASSWORD, OTHER) },
      directory: { [OLD_PASSWORD]: [ORIGIN, OTHER] }, removed: [OTHER],
    });
    expect(await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD })).toEqual({ ok: true, spaces: 1 });
    expect(w.spaces.forgetRemoved).toHaveBeenCalledWith(expect.any(String), OTHER);
    expect([...w.entries.get(dirKey(OLD_PASSWORD))!]).toEqual([ORIGIN]);
  });

  it('si ya no está en ningún espacio lo dice', async () => {
    const w = world({ accepted: { [OTHER]: keyIn(OLD_PASSWORD, OTHER) }, directory: { [OLD_PASSWORD]: [OTHER] }, removed: [OTHER] });
    expect(await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD })).toEqual({ ok: false, error: 'no_spaces_left' });
  });

  it('salir de un espacio lo quita del directorio', async () => {
    const w = world({ accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN) }, directory: { [OLD_PASSWORD]: [ORIGIN] } });
    await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD });
    expect(await w.service.leaveSpace({ key: ORIGIN })).toEqual({ ok: true });
    expect([...w.entries.get(dirKey(OLD_PASSWORD))!]).toEqual([]);
  });

  it('muestra los avisos de otros equipos una sola vez y no los que hizo este', async () => {
    const w = world({ accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN) }, directory: { [OLD_PASSWORD]: [ORIGIN] } });
    w.notices[ORIGIN] = [
      { id: 'n1', kind: 'password_reset', createdAt: 1700000000, thisDevice: false, by: { email: 'jefa@empresa.com', displayName: 'Jefa' } },
      { id: 'n2', kind: 'reinvited', createdAt: 1700000100, thisDevice: true, by: { email: 'jefa@empresa.com', displayName: 'Jefa' } },
    ];
    await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD });
    expect(w.service.notices().notices).toEqual([{
      id: 'n1', kind: 'password_reset', createdAt: 1700000000, by: { email: 'jefa@empresa.com', displayName: 'Jefa' }, spaceName: nameOf(ORIGIN),
    }]);
    await w.service.dismissNotices();
    expect(w.service.notices().notices).toEqual([]);
    await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD });
    expect(w.service.notices().notices).toEqual([]);
  });

  it('crear cuenta con un correo y contraseña que ya tienen espacios ofrece iniciar sesión', async () => {
    const w = world({ accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN) }, directory: { [OLD_PASSWORD]: [ORIGIN] } });
    expect(await w.service.signUp({ email: EMAIL, password: OLD_PASSWORD })).toEqual({ ok: false, error: 'account_exists' });
    expect(w.service.session()).toEqual({ account: null, unlocked: false });
    // Con otra contraseña el directorio responde como para un correo sin cuenta.
    expect(await w.service.signUp({ email: EMAIL, password: NEW_PASSWORD })).toEqual({ ok: true });
  });

  it('cerrar sesión espera lo que está en curso y después borra la clave', async () => {
    const w = world({ accepted: { [ORIGIN]: keyIn(OLD_PASSWORD, ORIGIN) }, directory: { [OLD_PASSWORD]: [ORIGIN] } });
    await w.service.signIn({ email: EMAIL, password: OLD_PASSWORD });
    let release!: () => void;
    const order: string[] = [];
    const task = w.service.withUnlocked(async (account: { spaceKey: (origin: string) => string }) => {
      await new Promise<void>((resolve) => { release = resolve; });
      order.push(`tarea:${account.spaceKey(ORIGIN) === keyIn(OLD_PASSWORD, ORIGIN)}`);
    });
    const closing = w.service.signOut().then(() => order.push('cerrada'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(() => w.service.withUnlocked(async () => {})).toThrow('Inicia sesión');
    expect(w.service.chatWrapKey()).toBeNull();
    release();
    await Promise.all([task, closing]);
    expect(order).toEqual(['tarea:true', 'cerrada']);
    expect(w.service.session()).toEqual({ account: null, unlocked: false });
  });
});
