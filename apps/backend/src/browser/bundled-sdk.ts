/**
 * Código del SDK de tracking que trae la app (`sdk/tracking-sdk.js`, la misma fuente que cada
 * espacio publica en su Worker). El preview de un `EventConfig` lo inyecta directo en la página
 * como contenido: no depende de la red ni de que algún espacio ya lo sirva, y valida la
 * configuración contra exactamente el motor de esta versión de la app.
 *
 * Con el SDK inyectado así, `document.currentScript` no tiene URL: el core no carga el módulo de
 * overlays (`tracker-qa.js`), que el preview no usa.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AppError } from '../lib/errors.js';

// apps/backend/{src,dist}/browser → raíz del repositorio → sdk/
const SDK_SOURCE = fileURLToPath(new URL('../../../../sdk/tracking-sdk.js', import.meta.url));
let cached: string | null = null;

export function bundledSdkSource(): string {
  if (cached) return cached;
  try {
    cached = readFileSync(SDK_SOURCE, 'utf8');
    return cached;
  } catch {
    throw new AppError('CONFIG_ERROR', 'No se encontró el SDK de tracking que trae la app, así que no se puede correr el preview.');
  }
}
