/**
 * «Actualizar SDK»: descarga y verificación de lanzamientos firmados (apps/desktop/src/sdk-release.cjs) y el
 * servicio que los despliega (sdk-update.cjs). Todo contra un servidor de lanzamientos falso (una función `fetch`):
 * firma válida e inválida, archivo alterado, llave equivocada o desconocida, versión vieja, límites de tamaño y de
 * tiempo, redirecciones, y quién puede actualizar. Sin red.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeReleaseServer, newKeys, SOURCE_URL, signedRelease, type TestKeys } from './helpers/fake-sdk-release.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const release: any = load('../../desktop/src/sdk-release.cjs');
const { createSdkReleaseCache, createSdkUpdater }: any = load('../../desktop/src/sdk-update.cjs');
const { compareSemver }: any = load('../../desktop/src/sdk-assets.cjs');

let keys: TestKeys;
let root: string;
beforeEach(() => {
  keys = newKeys();
  root = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-sdk-release-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sourceUrl = () => new URL(SOURCE_URL);
const latest = (fetchImpl: any, trusted = keys.trusted) => release.fetchLatestRelease({ sourceUrl: sourceUrl(), fetchImpl, keys: trusted });

describe('llaves públicas de la app', () => {
  const write = (value: unknown) => {
    const file = path.join(root, 'keys.json');
    writeFileSync(file, JSON.stringify(value));
    return file;
  };

  it('lee las llaves con su id y rechaza cualquier forma inválida', () => {
    expect(release.loadReleaseKeys(write({ algorithm: 'ed25519', keys: [{ id: keys.id, publicKey: keys.publicBase64 }] }))).toHaveLength(1);
    expect(release.loadReleaseKeys(write({ algorithm: 'ed25519', keys: [] }))).toEqual([]);
    for (const bad of [
      { algorithm: 'rsa', keys: [] },
      { algorithm: 'ed25519', keys: [{ id: 'X', publicKey: keys.publicBase64 }] },
      { algorithm: 'ed25519', keys: [{ id: keys.id, publicKey: 'AAAA' }] },
      { algorithm: 'ed25519', keys: [{ id: keys.id, publicKey: keys.publicBase64 }, { id: keys.id, publicKey: keys.publicBase64 }] },
      { algorithm: 'ed25519' },
    ]) {
      expect(() => release.loadReleaseKeys(write(bad))).toThrow(expect.objectContaining({ code: 'release_keys_invalid' }));
    }
  });

  it('el archivo versionado de la app es válido y no trae ninguna llave privada', () => {
    const file = path.join(path.dirname(load.resolve('../../desktop/src/sdk-release.cjs')), 'sdk-release-key.json');
    const text = readFileSync(file, 'utf8');
    expect(() => release.loadReleaseKeys(file)).not.toThrow();
    expect(text).not.toMatch(/PRIVATE KEY|"d"\s*:/);
  });

  it('la dirección de la lista solo puede ser HTTPS, sin credenciales ni puerto', () => {
    expect(release.resolveSourceUrl('').toString()).toBe(release.DEFAULT_RELEASES_URL);
    expect(release.resolveSourceUrl('https://releases.example.com/sdk.json').hostname).toBe('releases.example.com');
    for (const bad of ['http://releases.example.com/x', 'https://u:p@releases.example.com/x', 'https://releases.example.com:8443/x', 'file:///etc/passwd', 'no es una url']) {
      expect(() => release.resolveSourceUrl(bad)).toThrow(expect.objectContaining({ code: 'release_source_invalid' }));
    }
  });
});

describe('verificación del lanzamiento', () => {
  it('acepta un lanzamiento con firma válida y entrega sus archivos verificados', async () => {
    const { release: built, served } = signedRelease(keys);
    const server = fakeReleaseServer({ releases: [served] });
    const found = await latest(server.fetchImpl);
    expect(found.manifest.version).toBe('9.9.9');
    expect(found.keyId).toBe(keys.id);
    const files = await release.downloadReleaseFiles(found, { fetchImpl: server.fetchImpl });
    expect(files).toEqual(built.files);
  });

  it('elige el más nuevo, ignora borradores y pre-lanzamientos y etiquetas ajenas', async () => {
    const old = signedRelease(keys, { version: '1.0.0' });
    const next = signedRelease(keys, { version: '1.2.0' });
    const draft = signedRelease(keys, { version: '3.0.0' });
    const pre = signedRelease(keys, { version: '4.0.0' });
    const foreign = signedRelease(keys, { version: '5.0.0' });
    const server = fakeReleaseServer({
      releases: [old.served, { ...draft.served, draft: true }, next.served, { ...pre.served, prerelease: true }, { ...foreign.served, tag: 'v5.0.0' }],
    });
    expect((await latest(server.fetchImpl)).manifest.version).toBe('1.2.0');
  });

  it('rechaza una firma de otra llave (llave equivocada) y una llave que la app no conoce', async () => {
    const other = newKeys('gtm-agent-sdk-test');
    const wrongKey = signedRelease(keys, { signWith: other });
    await expect(latest(fakeReleaseServer({ releases: [wrongKey.served] }).fetchImpl)).rejects.toMatchObject({ code: 'release_signature_invalid' });

    const unknown = newKeys('otra-llave');
    const unknownKey = signedRelease(unknown);
    await expect(latest(fakeReleaseServer({ releases: [unknownKey.served] }).fetchImpl)).rejects.toMatchObject({ code: 'release_untrusted_key' });
  });

  it('rechaza un manifiesto alterado después de firmar (cualquier byte)', async () => {
    const { served } = signedRelease(keys);
    const altered = `${served.assets['sdk-manifest.json'] as string} `;
    await expect(latest(fakeReleaseServer({ releases: [{ ...served, assets: { ...served.assets, 'sdk-manifest.json': altered } }] }).fetchImpl))
      .rejects.toMatchObject({ code: 'release_signature_invalid' });
  });

  it('rechaza una firma mal formada o con campos de más', async () => {
    for (const overrides of [{ algorithm: 'rsa' }, { signature: 'AAAA' }, { extra: 'x' }, { keyId: 3 }]) {
      const { served } = signedRelease(keys, { signatureOverrides: overrides });
      await expect(latest(fakeReleaseServer({ releases: [served] }).fetchImpl)).rejects.toMatchObject({ code: expect.stringMatching(/^release_(signature_invalid|untrusted_key)$/) });
    }
  });

  it('sin ninguna llave en la app todo se rechaza (falla cerrada)', async () => {
    const { served } = signedRelease(keys);
    await expect(latest(fakeReleaseServer({ releases: [served] }).fetchImpl, [])).rejects.toMatchObject({ code: 'release_keys_missing' });
  });

  it('rechaza un archivo alterado con el mismo tamaño: no coincide el SHA-256', async () => {
    const { served } = signedRelease(keys, { tamperFile: 'tracking-sdk.js' });
    const server = fakeReleaseServer({ releases: [served] });
    const found = await latest(server.fetchImpl);
    await expect(release.downloadReleaseFiles(found, { fetchImpl: server.fetchImpl })).rejects.toMatchObject({ code: 'release_file_mismatch' });
  });

  it('un archivo más grande de lo que declara el manifiesto firmado se corta', async () => {
    const { served } = signedRelease(keys, { padFile: 'tracker-qa.js' });
    const server = fakeReleaseServer({ releases: [served] });
    const found = await latest(server.fetchImpl);
    await expect(release.downloadReleaseFiles(found, { fetchImpl: server.fetchImpl })).rejects.toMatchObject({ code: 'release_too_large' });
  });

  it('rechaza un manifiesto firmado de otra versión que la etiqueta (reemplazo de un lanzamiento viejo)', async () => {
    const old = signedRelease(keys, { version: '1.0.0' });
    const forged = { tag: 'sdk-v2.0.0', assets: old.served.assets };
    await expect(latest(fakeReleaseServer({ releases: [forged] }).fetchImpl)).rejects.toMatchObject({ code: 'release_manifest_invalid' });
  });

  it('un lanzamiento sin firma no esconde el anterior que sí está completo', async () => {
    const good = signedRelease(keys, { version: '1.0.0' });
    const incomplete = signedRelease(keys, { version: '2.0.0' });
    delete (incomplete.served.assets as Record<string, unknown>)['sdk-manifest.sig.json'];
    expect((await latest(fakeReleaseServer({ releases: [incomplete.served, good.served] }).fetchImpl)).manifest.version).toBe('1.0.0');
    await expect(latest(fakeReleaseServer({ releases: [incomplete.served] }).fetchImpl)).rejects.toMatchObject({ code: 'release_incomplete' });
    await expect(latest(fakeReleaseServer({ releases: [] }).fetchImpl)).rejects.toMatchObject({ code: 'release_none' });
  });
});

describe('límites de descarga', () => {
  it('corta una lista, un manifiesto o una firma que pasan el tope', async () => {
    const huge = () => new Response('x'.repeat(release.LIMITS.listBytes + 1), { status: 200 });
    await expect(latest(fakeReleaseServer({ releases: [], listOverride: huge }).fetchImpl)).rejects.toMatchObject({ code: 'release_too_large' });

    const declared = () => new Response('[]', { status: 200, headers: { 'content-length': String(release.LIMITS.listBytes + 1) } });
    await expect(latest(fakeReleaseServer({ releases: [], listOverride: declared }).fetchImpl)).rejects.toMatchObject({ code: 'release_too_large' });

    const { served } = signedRelease(keys);
    const big = { ...served, assets: { ...served.assets, 'sdk-manifest.json': 'x'.repeat(release.LIMITS.manifestBytes + 1) } };
    await expect(latest(fakeReleaseServer({ releases: [big] }).fetchImpl)).rejects.toMatchObject({ code: 'release_too_large' });
  });

  it('un pedido que no responde se corta por tiempo', async () => {
    const hanging = fakeReleaseServer({ releases: [], hang: () => true });
    await expect(release.boundedGet(SOURCE_URL, { fetchImpl: hanging.fetchImpl, maxBytes: 1024, allowedHosts: new Set(['api.github.com']), timeoutMs: 30 }))
      .rejects.toMatchObject({ code: 'release_timeout' });
  });

  it('solo HTTPS y solo hosts permitidos, también en las redirecciones', async () => {
    const allowed = new Set(['api.github.com', 'github.com']);
    const ok = vi.fn(async () => new Response('ok'));
    await expect(release.boundedGet('http://api.github.com/x', { fetchImpl: ok, maxBytes: 10, allowedHosts: allowed })).rejects.toMatchObject({ code: 'release_url_rejected' });
    await expect(release.boundedGet('https://evil.example/x', { fetchImpl: ok, maxBytes: 10, allowedHosts: allowed })).rejects.toMatchObject({ code: 'release_url_rejected' });
    await expect(release.boundedGet('https://api.github.com:8443/x', { fetchImpl: ok, maxBytes: 10, allowedHosts: allowed })).rejects.toMatchObject({ code: 'release_url_rejected' });
    expect(ok).not.toHaveBeenCalled();

    const toEvil = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }));
    await expect(release.boundedGet('https://github.com/x', { fetchImpl: toEvil, maxBytes: 10, allowedHosts: allowed })).rejects.toMatchObject({ code: 'release_url_rejected' });
    expect(toEvil).toHaveBeenCalledTimes(1);

    const loop = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://github.com/again' } }));
    await expect(release.boundedGet('https://github.com/x', { fetchImpl: loop, maxBytes: 10, allowedHosts: allowed })).rejects.toMatchObject({ code: 'release_url_rejected' });
  });

  it('sigue una redirección de GitHub a su host de descargas y nada más', async () => {
    const { release: built, served } = signedRelease(keys);
    const server = fakeReleaseServer({ releases: [served], redirectAssetsTo: 'https://objects.githubusercontent.com/gtm-agent' });
    const found = await latest(server.fetchImpl);
    expect(await release.downloadReleaseFiles(found, { fetchImpl: server.fetchImpl })).toEqual(built.files);
    // Un host de descarga que el lanzamiento invente no se sigue.
    const hostile = fakeReleaseServer({ releases: [served], redirectAssetsTo: 'https://evil.example' });
    await expect(latest(hostile.fetchImpl)).rejects.toMatchObject({ code: 'release_url_rejected' });
  });

  it('no manda credenciales ni cookies', async () => {
    const { served } = signedRelease(keys);
    const server = fakeReleaseServer({ releases: [served] });
    const spy = vi.fn(server.fetchImpl);
    await latest(spy);
    for (const [, init] of spy.mock.calls as unknown as Array<[string, Record<string, any>]>) {
      expect(init.credentials).toBe('omit');
      expect(JSON.stringify(init.headers).toLowerCase()).not.toMatch(/authorization|cookie|token/);
    }
  });

  it('un 404 y un fallo de red tienen su propio código', async () => {
    await expect(latest(fakeReleaseServer({ releases: [], status: { [SOURCE_URL]: 404 } }).fetchImpl)).rejects.toMatchObject({ code: 'release_not_found' });
    await expect(latest(async () => { throw new TypeError('fetch failed'); })).rejects.toMatchObject({ code: 'release_unreachable' });
  });
});

describe('servicio «Actualizar SDK»', () => {
  const APP = '0.1.0';
  const ACCOUNT = 'cuenta-1';
  const KEY = 'clave-espacio';

  function setup({ installed = '1.2.5', role = 'owner', workerState = 'current', updateResult = { ok: true, updated: true, verified: true, workerVersion: 5 }, appVersion = APP,
    releases = [signedRelease(keys).served], loadKeys = () => keys.trusted }: any = {}) {
    const server = fakeReleaseServer({ releases });
    const update = vi.fn(async (..._args: unknown[]) => updateResult);
    const updater = {
      check: vi.fn(async () => ({ ok: true, role, owner: { email: 'organiza@example.com', displayName: null }, sdkVersion: installed, state: workerState })),
      spaceFor: vi.fn(() => ({ key: KEY, role })),
      update,
    };
    const repoRoot = path.join(root, 'repo');
    mkdirSync(path.join(repoRoot, 'sdk'), { recursive: true });
    for (const name of ['tracking-sdk.js', 'tracker-qa.js', 'release.json']) {
      writeFileSync(path.join(repoRoot, 'sdk', name), readFileSync(path.join(__dirnameOfSdk(), name)));
    }
    const cache = createSdkReleaseCache({ dataDirectory: path.join(root, 'data'), keys: loadKeys });
    const sdk = createSdkUpdater({ updater, cache, repoRoot, appVersion, fetchImpl: server.fetchImpl, loadKeys, sourceUrl });
    return { sdk, updater, update, cache, server };
  }

  function __dirnameOfSdk() {
    return path.resolve(path.dirname(load.resolve('../../desktop/src/sdk-assets.cjs')), '..', '..', '..', 'sdk');
  }

  it('avisa que hay una versión nueva con sus notas, sin bajar ningún archivo del SDK', async () => {
    const { sdk, server } = setup();
    const status = await sdk.status(ACCOUNT, KEY);
    expect(status).toMatchObject({
      ok: true, state: 'update_available', installedVersion: '1.2.5', canUpdate: true, reason: null,
      release: { version: '9.9.9', notes: ['Mejora del motor de eventos.'], minAppVersion: '0.1.0' },
    });
    expect(server.calls.some((url) => url.endsWith('/tracking-sdk.js') || url.endsWith('/tracker-qa.js'))).toBe(false);
  });

  it('con la misma versión o una más vieja dice que está al día: no hay bajada de versión', async () => {
    for (const installed of ['9.9.9', '10.0.0']) {
      expect(await setup({ installed }).sdk.status(ACCOUNT, KEY)).toMatchObject({ state: 'up_to_date', canUpdate: false });
    }
    const older = setup({ installed: '10.0.0' });
    expect(await older.sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'organiza@example.com' })).toEqual({ ok: false, error: 'sdk_not_newer' });
    expect(older.update).not.toHaveBeenCalled();
    expect(older.server.calls).toEqual([]);
    const same = setup({ installed: '9.9.9' });
    expect(await same.sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'organiza@example.com' })).toEqual({ ok: false, error: 'sdk_not_newer' });
  });

  it('a quien no organiza le dice que no puede, y apply lo rechaza sin descargar nada', async () => {
    const { sdk, update, server } = setup({ role: 'member' });
    expect(await sdk.status(ACCOUNT, KEY)).toMatchObject({ state: 'update_available', canUpdate: false, reason: 'owner_must_update' });
    const before = server.calls.length;
    expect(await sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' })).toEqual({ ok: false, error: 'owner_required' });
    expect(update).not.toHaveBeenCalled();
    expect(server.calls).toHaveLength(before);
  });

  it('exige el Worker y el esquema al día y una app con la versión mínima', async () => {
    expect(await setup({ workerState: 'update_available' }).sdk.status(ACCOUNT, KEY)).toMatchObject({ canUpdate: false, reason: 'space_not_current' });
    const old = signedRelease(keys, { minAppVersion: '9.0.0' });
    expect(await setup({ releases: [old.served] }).sdk.status(ACCOUNT, KEY)).toMatchObject({ canUpdate: false, reason: 'app_update_required' });
    const blocked = setup({ releases: [old.served] });
    expect(await blocked.sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' })).toEqual({ ok: false, error: 'app_update_required' });
    expect(blocked.update).not.toHaveBeenCalled();
    const stale = setup({ workerState: 'update_available' });
    expect(await stale.sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' })).toEqual({ ok: false, error: 'space_not_current' });
    expect(stale.server.calls).toEqual([]);
  });

  it('despliega solo la versión que la persona confirmó, con los archivos verificados, y la guarda para no bajar de versión', async () => {
    const { sdk, update, cache } = setup();
    const result = await sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'organiza@example.com' });
    expect(result).toMatchObject({ ok: true, updated: true, verified: true, sdkVersion: '9.9.9' });
    expect(update).toHaveBeenCalledTimes(1);
    const [, , options] = update.mock.calls[0] as unknown as [string, string, { ownerEmail: string; sdk: any }];
    expect(options.ownerEmail).toBe('organiza@example.com');
    expect(options.sdk.source).toBe('release');
    expect(options.sdk.files.map((file: any) => file.name).sort()).toEqual(['tracker-qa.js', 'tracking-sdk.js']);
    expect(cache.load()).toMatchObject({ version: '9.9.9', source: 'release' });
  });

  it('si salió otra versión después de mostrar las notas, no despliega: hay que verlas de nuevo', async () => {
    const { sdk, update } = setup();
    expect(await sdk.apply(ACCOUNT, KEY, { version: '9.9.8', ownerEmail: 'x@example.com' })).toEqual({ ok: false, error: 'release_changed' });
    expect(update).not.toHaveBeenCalled();
  });

  it('con un archivo alterado, una firma inválida o una llave equivocada no llega a desplegar nada', async () => {
    for (const options of [{ tamperFile: 'tracker-qa.js' }, { signWith: newKeys(keys.id) }]) {
      const bad = signedRelease(keys, options as any);
      const { sdk, update } = setup({ releases: [bad.served] });
      const result = await sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/^release_/);
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('sin llaves en la app la actualización no existe: el estado lo explica y apply se rechaza', async () => {
    const { sdk, update } = setup({ loadKeys: () => [] });
    expect(await sdk.status(ACCOUNT, KEY)).toMatchObject({ state: 'error', error: 'release_keys_missing', canUpdate: false });
    expect((await sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' })).ok).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('sin red, el estado informa el error y sigue mostrando lo instalado', async () => {
    const { sdk } = setup();
    const offline = createSdkUpdater({
      updater: { check: async () => ({ ok: true, role: 'owner', owner: null, sdkVersion: '1.2.5', state: 'current' }), spaceFor: () => ({ role: 'owner' }), update: vi.fn() },
      cache: createSdkReleaseCache({ dataDirectory: path.join(root, 'data'), keys: () => keys.trusted }),
      repoRoot: path.join(root, 'repo'), appVersion: APP, loadKeys: () => keys.trusted, sourceUrl,
      fetchImpl: async () => { throw new TypeError('fetch failed'); },
    });
    expect(await offline.status(ACCOUNT, KEY)).toMatchObject({ ok: true, state: 'error', error: 'release_unreachable', installedVersion: '1.2.5' });
    expect(await sdk.status(ACCOUNT, KEY)).toMatchObject({ ok: true });
  });

  it('dos «Actualizar SDK» a la vez sobre el mismo espacio: corre uno solo', async () => {
    const { sdk, update } = setup();
    const [a, b] = await Promise.all([
      sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' }),
      sdk.apply(ACCOUNT, KEY, { version: '9.9.9', ownerEmail: 'x@example.com' }),
    ]);
    expect([a, b].filter((item) => item.error === 'update_in_progress')).toHaveLength(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('valida la versión que pide la interfaz', async () => {
    expect(await setup().sdk.apply(ACCOUNT, KEY, { version: 'latest', ownerEmail: 'x@example.com' } as any)).toEqual({ ok: false, error: 'invalid_request' });
  });
});

describe('guardado del último lanzamiento aprobado', () => {
  it('se vuelve a verificar al leerlo: un archivo cambiado en disco no vale', () => {
    const { release: built, served } = signedRelease(keys);
    const cache = createSdkReleaseCache({ dataDirectory: root, keys: () => keys.trusted });
    expect(cache.load()).toBeNull();
    cache.save({ bundle: built.bundle, signatureBytes: Buffer.from(served.assets['sdk-manifest.sig.json'] as string) });
    expect(cache.load()).toMatchObject({ version: '9.9.9' });
    writeFileSync(path.join(root, 'sdk-release', 'tracking-sdk.js'), '/* cambiado */');
    expect(cache.load()).toBeNull();
  });

  it('con otra llave pública ya no se acepta', () => {
    const { release: built, served } = signedRelease(keys);
    createSdkReleaseCache({ dataDirectory: root, keys: () => keys.trusted }).save({ bundle: built.bundle, signatureBytes: Buffer.from(served.assets['sdk-manifest.sig.json'] as string) });
    expect(createSdkReleaseCache({ dataDirectory: root, keys: () => newKeys(keys.id).trusted }).load()).toBeNull();
  });
});

describe('versiones', () => {
  it('compara X.Y.Z y rechaza lo que no lo es', () => {
    expect(compareSemver('1.2.5', '1.10.0')).toBe(-1);
    expect(compareSemver('2.0.0', '1.99.99')).toBe(1);
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.0', '1.0.0')).toBeNull();
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBeNull();
  });
});
