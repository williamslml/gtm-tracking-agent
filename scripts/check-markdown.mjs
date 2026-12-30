/**
 * Revisa los .md del repositorio: enlaces y anclas locales, un solo H1, encabezados
 * sin saltos, bloques de código con lenguaje y frontmatter válido.
 *   node scripts/check-markdown.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Las evals simulan textos de personas y de sitios: solo se revisa su frontmatter. */
const isEval = (file) => /^plugin\/evals(-sin-herramientas)?\//.test(file);
/** Se leen como texto dentro de otra cosa, sin título propio. */
const hasNoTitle = (file) => file.startsWith('.claude/commands/') || file.startsWith('.github/');
function requiredKeys(file) {
  if (basename(file) === 'SKILL.md') return ['name', 'description'];
  return file.startsWith('.claude/commands/') ? ['description'] : [];
}

const blank = (text) => text.replace(/[^\n]/g, '');

/** Quita el frontmatter y los bloques de código sin mover los números de línea. */
function readBody(text) {
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const lines = (frontmatter ? blank(frontmatter[0]) + text.slice(frontmatter[0].length) : text).split('\n');
  const blocks = [];
  let open = null;
  for (const [index, line] of lines.entries()) {
    const fence = /^[ >]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      lines[index] = '';
      if (fence?.[1].startsWith(open.mark) && !fence[2].trim()) open = null;
    } else if (fence) {
      open = { mark: fence[1], line: index + 1, language: fence[2].trim() };
      blocks.push(open);
      lines[index] = '';
    }
  }
  return { frontmatter: frontmatter?.[1] ?? null, lines, blocks, unclosed: open };
}

const headingsOf = (lines) =>
  lines.flatMap((line, index) => {
    const match = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    return match ? [{ level: match[1].length, text: match[2], line: index + 1 }] : [];
  });

/** Las anclas como las arma GitHub: las repetidas llevan `-1`, `-2`… */
function anchorsOf(lines) {
  const seen = new Map();
  return new Set(
    headingsOf(lines).map(({ text }) => {
      const slug = text
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
        .trim()
        .replace(/\s/g, '-');
      const times = seen.get(slug) ?? 0;
      seen.set(slug, times + 1);
      return times ? `${slug}-${times}` : slug;
    })
  );
}

/** @returns {[line: number, problem: string][]} */
function checkFrontmatter(file, text, frontmatter) {
  /** @type {[line: number, problem: string][]} */
  const problems = [];
  const required = requiredKeys(file);
  if (frontmatter === null) {
    if (required.length > 0) problems.push([1, 'falta el frontmatter']);
    else if (/^---\n[\w-]+:/.test(text)) problems.push([1, 'el frontmatter no se cierra']);
    return problems;
  }
  const values = new Map();
  for (const [index, line] of frontmatter.split('\n').entries()) {
    if (/^(\s|#|- |$)/.test(line)) continue;
    const pair = /^([\w-]+):(?:\s+(.*))?$/.exec(line);
    if (!pair) {
      problems.push([index + 2, 'línea de frontmatter que no se entiende']);
      continue;
    }
    const value = pair[2] ?? '';
    if (values.has(pair[1])) problems.push([index + 2, `"${pair[1]}" está repetido`]);
    values.set(pair[1], value);
    if (/^[^"'[{|>].*(: | #)/.test(value))
      problems.push([index + 2, `"${pair[1]}" necesita comillas: tiene «: » o « #»`]);
  }
  for (const key of required) if (!values.get(key)) problems.push([1, `falta "${key}" en el frontmatter`]);
  const name = values.get('name')?.replace(/^["']|["']$/g, '');
  if (basename(file) === 'SKILL.md' && name && name !== basename(dirname(file)))
    problems.push([1, `"name" es ${name} y la carpeta ${basename(dirname(file))}`]);
  return problems;
}

/** @returns {[line: number, problem: string][]} */
function checkLinks(root, file, lines) {
  /** @type {[line: number, problem: string][]} */
  const problems = [];
  lines.forEach((line, index) => {
    for (const [, link] of line.replace(/`[^`]*`/g, '').matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
      if (/^[a-z][a-z\d+.-]*:/i.test(link) || link.includes('${')) continue;
      const [path, anchor] = link.split('#').map(decodeURIComponent);
      const target = path ? posix.join(posix.dirname(file), path) : file;
      const full = join(root, target);
      if (!existsSync(full)) problems.push([index + 1, `enlace roto: ${link}`]);
      else if (anchor && statSync(full).isFile()) {
        const { lines: other } = readBody(readFileSync(full, 'utf8').replace(/\r\n/g, '\n'));
        if (!anchorsOf(other).has(anchor)) problems.push([index + 1, `ancla rota: ${link}`]);
      }
    }
  });
  return problems;
}

/** Problemas de un archivo, como `ruta:línea: problema`. */
export function checkMarkdown(root, file) {
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n');
  const { frontmatter, lines, blocks, unclosed } = readBody(text);
  const problems = checkFrontmatter(file, text, frontmatter);
  if (!isEval(file)) {
    for (const block of blocks) if (!block.language) problems.push([block.line, 'bloque de código sin lenguaje']);
    if (unclosed) problems.push([unclosed.line, 'bloque de código sin cerrar']);
    const headings = headingsOf(lines);
    const titles = headings.filter(({ level }) => level === 1).length;
    if (titles > 1 || (titles === 0 && !hasNoTitle(file)))
      problems.push([1, `debe tener un solo H1 y tiene ${titles}`]);
    headings.forEach(({ level, line }, index) => {
      if (index > 0 && level > headings[index - 1].level + 1)
        problems.push([line, `salta de H${headings[index - 1].level} a H${level}`]);
    });
    problems.push(...checkLinks(root, file, lines));
  }
  return problems.sort(([a], [b]) => a - b).map(([line, problem]) => `${file}:${line}: ${problem}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter((file) => file && existsSync(join(root, file)));
  const problems = files.flatMap((file) => checkMarkdown(root, file));
  if (problems.length > 0) {
    console.error(`${problems.join('\n')}\n\nHay ${problems.length} problemas en los .md.`);
    process.exit(1);
  }
  console.log(`${files.length} archivos .md sin problemas.`);
}
