/**
 * Construcción determinista del paquete del SDK (sdk/build.cjs) y firma de lanzamientos
 * (scripts/sdk-signing-keygen.cjs, scripts/sdk-sign.cjs). Sin red ni llaves reales.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const build: any = load('../../../sdk/build.cjs');
const keygen: any = load('../../../scripts/sdk-signing-keygen.cjs');
const signer: any = load('../../../scripts/sdk-sign.cjs');
const release: any = load('../../desktop/src/sdk-release.cjs');

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'gtm-agent-sdk-build-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('construcción del SDK', () => {
  it('es determinista: dos construcciones dan los mismos bytes y el mismo manifiesto', () => {
    const a = build.buildSdk({ apiOrigin: '' });
    const b = build.buildSdk({ apiOrigin: '' });
    expect(a.manifestJson).toBe(b.manifestJson);
    expect(a.files).toEqual(b.files);
  });

  it('el manifiesto describe exactamente los archivos, con versión, versión mínima de la app y notas', () => {
    const built = build.buildSdk({ apiOrigin: '' });
    expect(built.manifest).toMatchObject({ schema: 1, version: expect.stringMatching(/^\d+\.\d+\.\d+$/), minAppVersion: expect.any(String), notes: expect.any(Array) });
    expect(built.manifest.files.map((file: { name: string }) => file.name)).toEqual(['tracking-sdk.js', 'tracker-qa.js']);
    for (const { name, content } of built.files) {
      const entry = built.manifest.files.find((file: { name: string }) => file.name === name);
      expect(entry).toEqual({ name, sha256: createHash('sha256').update(content).digest('hex'), bytes: Buffer.byteLength(content) });
      expect(content.startsWith(`/*! gtm-agent-tracking-sdk ${built.version} ${name} */\n`)).toBe(true);
    }
    // El manifiesto no lleva fechas ni rutas del equipo (sería no determinista).
    expect(built.manifestJson).not.toMatch(/\d{4}-\d{2}-\d{2}T|[A-Z]:\\|\/Users\//);
  });

  it('por defecto los overlays quedan sin origen de backend (fallan cerrados) y solo se inyecta uno https explícito', () => {
    const closed = build.buildSdk({ apiOrigin: '' }).files.find((file: any) => file.name === 'tracker-qa.js').content;
    expect(closed).not.toContain('__TRACKER_API_ORIGIN__x');
    expect(closed).toMatch(/""/);
    const open = build.buildSdk({ apiOrigin: 'https://app.example.com/ruta' }).files.find((file: any) => file.name === 'tracker-qa.js').content;
    expect(open).toContain('https://app.example.com');
    expect(open).not.toContain('/ruta');
    for (const bad of ['http://app.example.com', 'no es url', 'https://u:p@app.example.com']) {
      expect(() => build.normalizeApiOrigin(bad)).toThrow();
    }
  });

  it('el SDK construido no apunta a ningún host central', () => {
    for (const { content } of build.buildSdk({ apiOrigin: '' }).files) expect(content).not.toMatch(/relay-gtm|sdk\.relay/);
  });

  it('rechaza versiones desalineadas entre el core y los overlays', () => {
    expect(() => build.readVersion("__trackingSdkVersion = '1.0.0'", "QA_VERSION = '1.0.1'")).toThrow(/no coinciden/);
    expect(() => build.readVersion('', '')).toThrow();
  });
});

describe('firma de lanzamientos', () => {
  const pair = keygen.generate('gtm-agent-sdk-test');
  const registered = [{ id: pair.id, publicKey: pair.publicKey }];

  it('la llave pública derivada de la privada coincide y la privada es un PEM', () => {
    expect(keygen.publicKeyOf(pair.privatePem)).toBe(pair.publicKey);
    expect(pair.privatePem).toContain('PRIVATE KEY');
    expect(Buffer.from(pair.publicKey, 'base64')).toHaveLength(32);
    expect(() => keygen.generate('X')).toThrow();
  });

  it('firma el manifiesto y la app lo verifica con la llave pública fijada', () => {
    const manifestJson = build.buildSdk({ apiOrigin: '' }).manifestJson;
    const manifestBytes = Buffer.from(manifestJson);
    const keyFile = path.join(root, 'keys.json');
    writeFileSync(keyFile, JSON.stringify({ algorithm: 'ed25519', keys: registered }));
    const version = JSON.parse(manifestJson).version;
    const keys = release.loadReleaseKeys(keyFile);
    const content = signer.signManifest({ manifestBytes, privatePem: pair.privatePem, registered, expectedTag: `sdk-v${version}`, verifyKeys: keys });
    expect(release.verifySignedManifest({ manifestBytes, signatureBytes: Buffer.from(content), keys }).keyId).toBe(pair.id);
    // Cualquier cambio del manifiesto invalida la firma.
    expect(() => release.verifySignedManifest({ manifestBytes: Buffer.from(`${manifestJson} `), signatureBytes: Buffer.from(content), keys })).toThrow();
  });

  it('rechaza una llave que no está registrada y una etiqueta que no coincide con la versión', () => {
    const manifestBytes = Buffer.from(build.buildSdk({ apiOrigin: '' }).manifestJson);
    const stranger = keygen.generate('otra-llave');
    expect(() => signer.signManifest({ manifestBytes, privatePem: stranger.privatePem, registered, expectedTag: undefined })).toThrow(/no figura/);
    expect(() => signer.signManifest({ manifestBytes, privatePem: pair.privatePem, registered, expectedTag: 'sdk-v0.0.1' })).toThrow(/no coincide/);
  });

  it('la llave privada nunca se versiona: el archivo de llaves públicas no la trae y .gitignore la excluye', () => {
    const root2 = path.resolve(path.dirname(load.resolve('../../desktop/src/sdk-release.cjs')), '..', '..', '..');
    expect(readFileSync(path.join(root2, '.gitignore'), 'utf8')).toMatch(/\*\.sdk-signing-key/);
    expect(readFileSync(path.join(root2, 'apps', 'desktop', 'src', 'sdk-release-key.json'), 'utf8')).not.toMatch(/PRIVATE/);
  });
});
