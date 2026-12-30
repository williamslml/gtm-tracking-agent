/** SDK de tracking que usa la prueba previa, antes de crear nada en GTM. */
import { readFileSync } from 'node:fs';

/** Lo reemplaza el build por el contenido del archivo; en desarrollo se lee del repositorio. */
declare const __SDK_SOURCE__: string | undefined;

let cached: string | null = null;

export function bundledSdkSource(): string {
  cached ??=
    typeof __SDK_SOURCE__ === 'string'
      ? __SDK_SOURCE__
      : readFileSync(new URL('../../../sdk/tracking-sdk.js', import.meta.url), 'utf8');
  return cached;
}
