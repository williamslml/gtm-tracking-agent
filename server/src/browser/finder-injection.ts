/**
 * Prepara el código de `@medv/finder` (MIT, antonmedv/finder) para evaluarlo en la
 * página. Genera el selector CSS más corto y VERIFICA que sea único contra el DOM real. Se usa cuando el
 * elemento no tiene un identificador estable propio ni cerca.
 *
 * El paquete es ESM puro (`export function finder(...)`). En vez de depender de un CDN (problemas de CSP
 * y de red en sitios ajenos), se lee una sola vez, se le quitan los `export ` y se expone `finder` en un
 * global fijo de la página.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Vitest no admite `import.meta.resolve`. `createRequire` funciona igual en Node y en Vitest, con la
// resolución CJS de node_modules.
/** Lo reemplaza el build por el contenido del archivo. */
declare const __FINDER_SOURCE__: string | undefined;

/**
 * Nombre del global expuesto en la página. Repetido como string LITERAL
 * dentro de `describeElements` (element-collector.ts) porque esa función se serializa vía
 * `.toString()` y corre aislada en el navegador (ver su comentario) — no
 * puede importar esta constante. Si cambia el nombre, hay que actualizar los
 * dos lugares a mano.
 */
const FINDER_GLOBAL_NAME = '__gtmAgentFinder';

let cachedSource: string | null = null;

/** Devuelve (y cachea) el source transformado, listo para `page.evaluate`. */
export function getFinderInjectionSource(): string {
  if (cachedSource) return cachedSource;
  const raw =
    typeof __FINDER_SOURCE__ === 'string'
      ? __FINDER_SOURCE__
      : readFileSync(createRequire(import.meta.url).resolve('@medv/finder'), 'utf-8');
  cachedSource = `${raw.replace(/^export /gm, '')}\nglobalThis.${FINDER_GLOBAL_NAME} = finder;`;
  return cachedSource;
}
