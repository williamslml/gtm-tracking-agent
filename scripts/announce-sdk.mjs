/**
 * Anuncia en GitHub la versión publicada del SDK. Quien sigue los releases del repositorio
 * recibe el correo de GitHub.
 *   node scripts/announce-sdk.mjs             muestra el anuncio, sin crear nada
 *   node scripts/announce-sdk.mjs --publish   lo crea con la orden gh
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const LEVEL = { recommended: 'Actualización recomendada', optional: 'Actualización opcional' };

export function announcement({ repository, commit, version, file, integrity }, { guide, versions }) {
  if (!commit) throw new Error(`La versión ${version} todavía no está publicada. Primero sigue docs/SDK_RELEASE.md.`);
  const news = versions.find((item) => item.version === version);
  if (!news) throw new Error(`Falta la versión ${version} en sdk/changelog.json.`);
  const notes = [
    `**${LEVEL[news.level]}.** ${news.note}`,
    `Tu sitio sigue con la versión que tiene hasta que la cambies: [cómo actualizar](${guide}).`,
    `\`\`\`html\n<script async crossorigin="anonymous"\n  src="https://cdn.jsdelivr.net/gh/${repository}@${commit}/sdk/releases/${version}/${file}"\n  integrity="${integrity}"></script>\n\`\`\``,
  ].join('\n\n');
  return { tag: `sdk-v${version}`, title: `SDK ${version}`, notes, commit, repository };
}

// Por una ruta enlazada, `argv[1]` no es la ruta real.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { tag, title, notes, commit, repository } = announcement(
      json('server/src/config/sdk-release.json'),
      json('sdk/changelog.json')
    );
    if (process.argv.includes('--publish')) {
      execFileSync(
        'gh',
        ['release', 'create', tag, '--repo', repository, '--target', commit, '--title', title, '--notes', notes],
        { stdio: 'inherit' }
      );
    } else {
      console.log(
        `${title} (${tag})\n\n${notes}\n\nNo se creó nada. Para anunciarlo: node scripts/announce-sdk.mjs --publish`
      );
    }
  } catch (error) {
    console.error(`No se pudo anunciar: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
