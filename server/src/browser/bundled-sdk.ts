/** SDK que usa la prueba previa: la versión publicada, la misma que instala el plugin en los sitios. */
import { readFileSync } from 'node:fs';
import manifest from '../config/sdk-release.json' with { type: 'json' };

/** Lo reemplaza el build por el contenido del archivo; en desarrollo se lee del repositorio. */
declare const __SDK_SOURCE__: string | undefined;

let cached: string | null = null;

export function bundledSdkSource(): string {
  cached ??=
    typeof __SDK_SOURCE__ === 'string'
      ? __SDK_SOURCE__
      : readFileSync(new URL(`../../../sdk/releases/${manifest.version}/${manifest.file}`, import.meta.url), 'utf8');
  return cached;
}
