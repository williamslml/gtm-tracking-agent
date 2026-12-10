#!/usr/bin/env node
/**
 * Genera EN ESTE EQUIPO el par de llaves Ed25519 con el que se firman los lanzamientos del SDK
 * (`.github/workflows/release-sdk.yml`). Se corre una sola vez, a mano, por quien administra el repositorio:
 *
 *   node scripts/sdk-signing-keygen.cjs [--id gtm-agent-sdk-2026-12] [--out <archivo>]
 *
 * - La llave PRIVADA se escribe solo en el archivo de `--out` (PEM PKCS#8, permisos 0600) y NUNCA se imprime
 *   ni se registra. El archivo no se sobrescribe si ya existe. Guárdala como secreto `SDK_SIGNING_KEY` del
 *   repositorio en GitHub (Settings > Secrets and variables > Actions) y bórrala del equipo o déjala en un
 *   gestor de contraseñas. Nunca se versiona (`.gitignore` ignora `*.sdk-signing-key`).
 * - La llave PÚBLICA y su id se imprimen para agregarlas a `apps/desktop/src/sdk-release-key.json` (se versiona).
 *   Rotación: agrega la llave nueva a esa lista, publica una versión de la app con ambas y firma los lanzamientos
 *   con la nueva; cuando ninguna app en uso necesite la vieja, quítala en una versión posterior.
 */
'use strict';

const { createPrivateKey, createPublicKey, generateKeyPairSync } = require('node:crypto');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const KEY_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/;

function option(argv, name) {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/** Par nuevo: `{ id, privatePem, publicKey }` con la pública como los 32 bytes crudos en base64. */
function generate(id) {
  if (!KEY_ID.test(id)) throw new Error('El id debe tener entre 3 y 64 caracteres: minúsculas, números, punto, guion y guion bajo.');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  return { id, privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey: Buffer.from(jwk.x, 'base64url').toString('base64') };
}

/** Llave pública (base64 de 32 bytes) de una llave privada PEM. */
function publicKeyOf(privatePem) {
  const jwk = createPublicKey(createPrivateKey(privatePem)).export({ format: 'jwk' });
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function main(argv) {
  const now = new Date();
  const id = option(argv, '--id') ?? `gtm-agent-sdk-${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const out = path.resolve(option(argv, '--out') ?? `${id}.sdk-signing-key`);
  if (existsSync(out)) throw new Error(`Ya existe ${out}. No se sobrescribe una llave: elige otro --out.`);
  const pair = generate(id);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, pair.privatePem, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  console.log(`Llave privada escrita en: ${out}`);
  console.log('  Guárdala como el secreto SDK_SIGNING_KEY del repositorio y no la subas a git ni la compartas.');
  console.log('');
  console.log('Agrega esto a "keys" en apps/desktop/src/sdk-release-key.json y publica la app:');
  console.log(JSON.stringify({ id: pair.id, publicKey: pair.publicKey }, null, 2));
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { KEY_ID, generate, publicKeyOf };
