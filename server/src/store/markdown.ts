/**
 * Lectura y escritura de las notas `.md`. La persona puede editarlas a mano, así
 * que solo se reemplaza la sección que cambia y se conserva todo lo demás.
 */
export interface MarkdownTable {
  headers: string[];
  rows: string[][];
}

/**
 * Un texto ajeno (del sitio, de GTM o de una nota) sin que abra enlaces, imágenes ni HTML. Conserva
 * los saltos de línea y aplicarlo dos veces da lo mismo, así que sirve para comparar con lo ya escrito.
 */
export const inertText = (text: string): string =>
  text
    .replace(/[^\S\n]+|[\p{Cc}\p{Cf}](?<!\n)/gu, ' ')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/\]\(/g, '] (')
    .trim();

/** Lo mismo para una línea suelta: ni agrega renglones ni empieza un título, una lista o un bloque. */
export const inertLine = (text: string): string =>
  inertText(text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')).replace(/^(?=[#`~=*+_[-])/, '\\');

const escapeCell = (value: string) =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n|[\r\n\v\f\x85\u2028\u2029]/g, '<br>')
    .trim();

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  const body = line.trim().replace(/^\|/, '');
  for (let i = 0; i < body.length; i++) {
    const char = body[i]!;
    if (char === '\\' && (body[i + 1] === '|' || body[i + 1] === '\\')) cell += body[++i];
    else if (char === '|') {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  if (cell.trim()) cells.push(cell);
  return cells.map((value) => value.trim().replace(/<br\s*\/?>/gi, '\n'));
}

const isSeparator = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

export function renderTable({ headers, rows }: MarkdownTable): string {
  const line = (cells: string[]) => `| ${cells.map(escapeCell).join(' | ')} |`;
  return [line(headers), `|${headers.map(() => '---').join('|')}|`, ...rows.map(line)].join('\n');
}

/** Primera tabla de un texto. Una fila corta se completa con celdas vacías. */
export function parseTable(text: string): MarkdownTable | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line, i) => line.includes('|') && isSeparator(lines[i + 1] ?? ''));
  if (start < 0) return null;
  const headers = splitRow(lines[start]!);
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith('|')) break;
    const cells = splitRow(line);
    if (cells.some(Boolean)) rows.push(headers.map((_, i) => cells[i] ?? ''));
  }
  return { headers, rows };
}

function sectionRange(lines: string[], heading: string): [number, number] | null {
  let fenced = false;
  let start = -1;
  for (const [i, line] of lines.entries()) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced || !/^##\s/.test(line)) continue;
    if (start >= 0) return [start, i];
    if (line.replace(/^##\s+/, '').trim() === heading) start = i;
  }
  return start < 0 ? null : [start, lines.length];
}

export function listSections(text: string): string[] {
  let fenced = false;
  return text.split(/\r?\n/).flatMap((line) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    return !fenced && /^##\s/.test(line) ? [line.replace(/^##\s+/, '').trim()] : [];
  });
}

export function readSection(text: string, heading: string): string | null {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  return range
    ? lines
        .slice(range[0] + 1, range[1])
        .join('\n')
        .trim()
    : null;
}

/** Cambia solo la tabla de la sección; conserva el texto que la persona escribió alrededor. */
export function writeSectionTable(text: string, heading: string, table: MarkdownTable, intro = ''): string {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  const range = sectionRange(lines, heading);
  const rendered = renderTable(table).split('\n');
  if (!range) return [...lines, '', `## ${heading}`, '', ...(intro ? [intro, ''] : []), ...rendered, ''].join('\n');
  const body = lines.slice(range[0] + 1, range[1]);
  const start = body.findIndex((line, i) => line.includes('|') && isSeparator(body[i + 1] ?? ''));
  let next: string[];
  if (start < 0) next = ['', ...body.filter((line, i) => line.trim() || i > 0), '', ...rendered, ''];
  else {
    let end = start + 2;
    while (body[end]?.trim().startsWith('|')) end++;
    next = [...body.slice(0, start), ...rendered, ...body.slice(end)];
    if (next.at(-1)?.trim()) next.push('');
  }
  return [...lines.slice(0, range[0] + 1), ...next, ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}

export function removeSection(text: string, heading: string): string {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return text;
  return [...lines.slice(0, range[0]), ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}
