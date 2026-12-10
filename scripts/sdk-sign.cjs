#!/usr/bin/env node
/**
 * Firma el manifiesto de un lanzamiento del SDK (lo usa `.github/workflows/release-sdk.yml`):
 *
 *   SDK_SIGNING_KEY=<PEM> node scripts/sdk-sign.cjs --manifest release/sdk-manifest.json --out release/sdk-manifest.sig.json --tag sdk-v1.2.5
 *
 * - La llave privada llega solo por la variable de entorno `SDK_SIGNING_KEY` (secreto del repositorio), nunca por
 *   argumentos ni archivos, y no se imprime. Es una llave de firma, no un token de Cloudflare ni de GitHub.
 * - Solo firma con una llave cuya parte pública figure en `apps/desktop/src/sdk-release-key.json`: una llave sin
 *   registrar produciría lanzamientos que ninguna app acepta.
 * - La etiqueta (`--tag`) tiene que ser `sdk-v<versión del manifiesto>`.
 * - Después de firmar, verifica la firma con el mismo código que usa la app (`apps/desktop/src/sdk-release.cjs`).
 * La firma es sobre los bytes exactos del archivo del manifiesto.
 */
'use strict';

const { createPrivateKey, sign } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { publicKeyOf } = require('./sdk-signing-keygen.cjs');
const { loadReleaseKeys, verifySignedManifest } = require('../apps/desktop/src/sdk-release.cjs');

function option(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/** Firma `manifestBytes`. Devuelve el contenido (texto) del archivo de firma. */
function signManifest({ manifestBytes, privatePem, registered, expectedTag, verifyKeys = loadReleaseKeys() }) {
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (expectedTag !== undefined && expectedTag !== `sdk-v${manifest.version}`) {
    throw new Error(`La etiqueta ${expectedTag} no coincide con la versión del manifiesto (${manifest.version}).`);
  }
  const publicKey = publicKeyOf(privatePem);
  const entry = registered.find((item) => item.publicKey === publicKey);
  if (!entry) throw new Error('La llave de firma no figura en apps/desktop/src/sdk-release-key.json.');
  const signature = sign(null, manifestBytes, createPrivateKey(privatePem)).toString('base64');
  const content = `${JSON.stringify({ keyId: entry.id, algorithm: 'ed25519', signature }, null, 2)}\n`;
  // Verificación con el mismo código que la app, usando solo lo versionado.
  verifySignedManifest({ manifestBytes, signatureBytes: Buffer.from(content), keys: verifyKeys, expectedVersion: manifest.version });
  return content;
}

function main(argv) {
  const manifestPath = option(argv, '--manifest');
  const outPath = option(argv, '--out');
  if (!manifestPath || !outPath) throw new Error('Uso: sdk-sign.cjs --manifest <sdk-manifest.json> --out <firma.json> [--tag sdk-vX.Y.Z]');
  const privatePem = process.env.SDK_SIGNING_KEY;
  if (!privatePem || !privatePem.includes('PRIVATE KEY')) throw new Error('Falta SDK_SIGNING_KEY (secreto del repositorio con la llave privada en PEM).');
  const registered = JSON.parse(readFileSync(path.join(__dirname, '..', 'apps', 'desktop', 'src', 'sdk-release-key.json'), 'utf8')).keys;
  const content = signManifest({ manifestBytes: readFileSync(manifestPath), privatePem, registered, expectedTag: option(argv, '--tag') });
  writeFileSync(outPath, content);
  console.log(`Manifiesto firmado y verificado: ${outPath}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { signManifest };
