/**
 * Copia mínima del servicio compartido (`apps/cloudflare`) para las pruebas de espacios:
 * las migraciones y `release.json` reales, una plantilla `wrangler.toml` y un código de
 * Worker de mentira cuya versión se puede cambiar.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'cloudflare');
const REAL_SDK = path.resolve(REAL, '..', '..', 'sdk');

export type Release = { workerVersion: number; schemaVersion: number; manifest?: unknown };

export function realRelease(): Release {
  return JSON.parse(readFileSync(path.join(REAL, 'src', 'release.json'), 'utf8'));
}

export function writeFakeRepo(repoRoot: string, { release = realRelease(), migrations }: { release?: Release; migrations?: string[] } = {}) {
  const template = path.join(repoRoot, 'apps', 'cloudflare');
  rmSync(template, { recursive: true, force: true });
  mkdirSync(path.join(template, 'src', 'testing'), { recursive: true });
  mkdirSync(path.join(template, 'migrations'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'node_modules'), { recursive: true });
  writeFileSync(path.join(template, 'wrangler.toml'), 'name = "gtm-agent-space-service"\nmain = "src/index.ts"\ncompatibility_date = "2026-11-21"\n');
  writeFileSync(path.join(template, 'src', 'index.ts'), `export default { version: ${release.workerVersion} };\n`);
  writeFileSync(path.join(template, 'src', 'index.test.ts'), 'prueba');
  writeFileSync(path.join(template, 'src', 'testing', 'd1.ts'), 'prueba');
  writeFileSync(path.join(template, '.dev.vars'), 'PASSWORD_PEPPER=no-copiar');
  writeFileSync(path.join(template, 'src', 'release.json'), JSON.stringify(release));
  // Carpeta pública del Worker (`_headers`) y las fuentes reales del SDK que la app construye y publica en cada espacio.
  mkdirSync(path.join(template, 'public'), { recursive: true });
  copyFileSync(path.join(REAL, 'public', '_headers'), path.join(template, 'public', '_headers'));
  // Lo que haya quedado de una construcción local no se copia a un espacio.
  mkdirSync(path.join(template, 'public', 'sdk', 'v1'), { recursive: true });
  writeFileSync(path.join(template, 'public', 'sdk', 'v1', 'tracking-sdk.js'), '/* construcción local vieja: no se debe publicar */');
  mkdirSync(path.join(repoRoot, 'sdk'), { recursive: true });
  for (const name of ['tracking-sdk.js', 'tracker-qa.js', 'release.json']) copyFileSync(path.join(REAL_SDK, name), path.join(repoRoot, 'sdk', name));
  const files = (migrations ?? readdirSync(path.join(REAL, 'migrations')).filter((name) => name.endsWith('.sql'))).sort();
  for (const name of files) copyFileSync(path.join(REAL, 'migrations', name), path.join(template, 'migrations', name));
  return { migrations: files, template };
}
