/**
 * Prepara el source de `@medv/finder` (MIT, antonmedv/finder — genera el
 * selector CSS más corto que además VERIFICA ser único contra el DOM real,
 * con fallback a nth-child) para inyectarse como script clásico en la página
 * del sitio del cliente. Investigación explícita del usuario ("investiga
 * libreria u algo para mejor esto"): el armado de selector anterior
 * (`describeStep` en runner.ts) seguía una jerarquía de reglas pero nunca
 * confirmaba unicidad real — este paquete sí, y es ínfimo (~1.5kb min+gzip).
 *
 * El paquete es ESM puro (`export function finder(...)`) — en vez de
 * depender de un CDN externo vía `page.addScriptTag({ url })` (problemas de
 * CSP/red contra sitios de terceros arbitrarios, uno por cada propiedad
 * conectada), se lee su source una sola vez, se le sacan los `export ` (para
 * poder inyectarlo como script clásico, sin `type: "module"`) y se expone
 * `finder` en un global fijo del lado de la página.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// `import.meta.resolve` no está soportado bajo el module runner de Vitest
// (bug real encontrado corriendo los tests de esta misma sesión: "[module
// runner] import.meta.resolve is not supported") — `createRequire` sí
// funciona igual en Node real (tsx) y en Vitest, misma resolución CJS
// clásica de node_modules.
const require = createRequire(import.meta.url);

/**
 * Nombre del global expuesto en la página. Repetido como string LITERAL
 * dentro de `analyzeElement` (runner.ts) porque esa función se serializa vía
 * `.toString()` y corre aislada en el navegador (ver su comentario) — no
 * puede importar esta constante. Si cambia el nombre, hay que actualizar los
 * dos lugares a mano.
 */
export const FINDER_GLOBAL_NAME = '__gtmAgentFinder';

let cachedSource: string | null = null;

/** Devuelve (y cachea) el source transformado, listo para `page.addScriptTag({ content })`. */
export function getFinderInjectionSource(): string {
  if (cachedSource) return cachedSource;
  const finderPath = require.resolve('@medv/finder');
  const raw = readFileSync(finderPath, 'utf-8');
  cachedSource = `${raw.replace(/^export /gm, '')}\nglobalThis.${FINDER_GLOBAL_NAME} = finder;`;
  return cachedSource;
}
