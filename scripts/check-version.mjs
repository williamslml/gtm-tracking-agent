/**
 * Falla si cambió lo que se instala y no subió `version` en plugin.json: Claude Code no
 * ofrece la actualización a quien ya tiene esa versión.
 * Solo usa el git local, sin red. Sin historial o sin la rama principal no hay con qué comparar:
 * lo dice y sigue. Con `--require`, en ese caso falla.
 *   node scripts/check-version.mjs [--require]
 * `VERSION_BASE`: en CI, el commit que había en la principal antes de subir varios a la vez.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST = 'plugin/.claude-plugin/plugin.json';
/** Las evals no cambian nada para quien usa el plugin. */
const INSTALLED = ['plugin', ':(exclude)plugin/evals', ':(exclude)plugin/evals-sin-herramientas'];

/** `true` si `next` es posterior a `previous`, las dos como `1.2.3`. */
export function isNewer(next, previous) {
  const [a, b] = [next, previous].map((version) => version.split('.').map(Number));
  const index = a.findIndex((part, position) => part !== b[position]);
  return index >= 0 && a[index] > b[index];
}

/**
 * El problema de la carpeta `root`, `null` si no hay ninguno o `undefined` si no hay con qué comparar.
 * `previous` es el commit anterior de la principal, cuando se conoce.
 */
export function versionProblem(root, previous) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const commit = (ref) => {
    try {
      return git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).trim();
    } catch {
      return null;
    }
  };
  const head = commit('HEAD');
  const main = commit('origin/main') ?? commit('main');
  if (!head || !main) return undefined;
  let base;
  try {
    base = git('merge-base', main, head).trim();
  } catch {
    // Un clon parcial no tiene el punto en común.
    return undefined;
  }
  // En la principal se compara con lo que había antes de integrar; lo que está sin commit, con HEAD.
  if (base === head && !git('status', '--porcelain', '--', ...INSTALLED).trim()) {
    const before = (previous && commit(previous)) || commit('HEAD^');
    // Sin padre en un clon recortado no se sabe qué había.
    if (!before && git('rev-parse', '--is-shallow-repository').trim() === 'true') return undefined;
    base = before ?? head;
  }
  const changed = [
    ...git('diff', '--name-only', base, '--', ...INSTALLED).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard', '--', ...INSTALLED).split('\n'),
  ].filter(Boolean);
  if (changed.length === 0) return null;
  const before = JSON.parse(git('show', `${base}:${MANIFEST}`)).version;
  const now = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8')).version;
  return isNewer(now, before)
    ? null
    : `Cambiaron ${changed.length} archivos de plugin/ y la versión sigue en ${now}. Súbela en ${MANIFEST}: sin eso, quien ya lo instaló no recibe el cambio.`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problem = versionProblem(fileURLToPath(new URL('..', import.meta.url)), process.env.VERSION_BASE);
  const skipped =
    'No se comparó la versión del plugin: falta la rama principal o el historial. Con `git fetch origin main` se puede comparar.';
  if (problem || (problem === undefined && process.argv.includes('--require'))) {
    console.error(problem ?? skipped);
    process.exit(1);
  }
  console.log(problem === undefined ? skipped : 'La versión del plugin está al día.');
}
