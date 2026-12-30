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

/** Con uno o dos guiones hace falta además una barra: sin ella puede ser una lista vacía. */
const isSeparator = (line: string) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && /\||---/.test(line);

/** Dónde está la primera tabla: su encabezado y la línea que sigue a su última fila. */
function tableRange(lines: string[]): [number, number] | null {
  const start = lines.findIndex((line, i) => line.includes('|') && isSeparator(lines[i + 1] ?? ''));
  if (start < 0) return null;
  // Las barras de los extremos son opcionales, y quien no las puso arriba tampoco las pone en las filas.
  const isOpen = !lines[start]!.trim().startsWith('|');
  let end = start + 2;
  while (lines[end]?.trim().startsWith('|') || (isOpen && lines[end]?.includes('|'))) end++;
  return [start, end];
}

/** Qué líneas están dentro de un bloque de código. Uno sin cerrar no esconde el resto de la nota. */
function fencedLines(lines: string[]): boolean[] {
  const marks = lines.flatMap((line, i) => (/^\s*```/.test(line) ? [i] : []));
  if (marks.length % 2 === 1) marks.pop();
  return lines.map((_, i) => marks.some((mark, k) => k % 2 === 0 && i >= mark && i <= marks[k + 1]!));
}

export function renderTable({ headers, rows }: MarkdownTable): string {
  const line = (cells: string[]) => `| ${cells.map(escapeCell).join(' | ')} |`;
  return [line(headers), `|${headers.map(() => '---').join('|')}|`, ...rows.map(line)].join('\n');
}

/** Primera tabla de un texto. Una fila corta se completa con celdas vacías. */
export function parseTable(text: string): MarkdownTable | null {
  const lines = text.split(/\r?\n/);
  const range = tableRange(lines);
  if (!range) return null;
  const headers = splitRow(lines[range[0]]!);
  const rows: string[][] = [];
  for (const line of lines.slice(range[0] + 2, range[1])) {
    const cells = splitRow(line);
    if (cells.some(Boolean)) rows.push(headers.map((_, i) => cells[i] ?? ''));
  }
  return { headers, rows };
}

function sectionRange(lines: string[], heading: string): [number, number] | null {
  const fenced = fencedLines(lines);
  let start = -1;
  for (const [i, line] of lines.entries()) {
    if (fenced[i] || !/^##\s/.test(line)) continue;
    if (start >= 0) return [start, i];
    if (line.replace(/^##\s+/, '').trim() === heading) start = i;
  }
  return start < 0 ? null : [start, lines.length];
}

export function listSections(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const fenced = fencedLines(lines);
  return lines.flatMap((line, i) => (!fenced[i] && /^##\s/.test(line) ? [line.replace(/^##\s+/, '').trim()] : []));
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
  const previous = tableRange(body);
  let next: string[];
  if (!previous) next = ['', ...body.filter((line, i) => line.trim() || i > 0), '', ...rendered, ''];
  else {
    next = [...body.slice(0, previous[0]), ...rendered, ...body.slice(previous[1])];
    if (next.at(-1)?.trim()) next.push('');
  }
  return [...lines.slice(0, range[0] + 1), ...next, ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}

/**
 * La tabla nueva con lo que la persona agregó a la anterior: sus filas y sus columnas. `isOwn` dice qué filas
 * escribe el plugin; esas se reemplazan o desaparecen.
 */
export function keepAdditions(
  previous: MarkdownTable | null,
  next: MarkdownTable,
  isOwn: (name: string) => boolean
): MarkdownTable {
  if (!previous) return next;
  const extra = previous.headers.slice(next.headers.length);
  const before = new Map(previous.rows.map((row) => [row[0]!, row]));
  return {
    headers: [...next.headers, ...extra],
    rows: [
      ...next.rows.map((row) => [...row, ...extra.map((_, i) => before.get(row[0]!)?.[next.headers.length + i] ?? '')]),
      ...previous.rows.filter((row) => !isOwn(row[0]!)),
    ],
  };
}

/** Cambia el contenido de una sección, o la agrega al final. `render` recibe lo que había, o null. */
export function writeSection(text: string, heading: string, render: (previous: string | null) => string): string {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading) ?? [lines.length, lines.length];
  const parts = [
    lines.slice(0, range[0]).join('\n').trimEnd(),
    `## ${heading}\n\n${render(readSection(text, heading)).trim()}`,
    lines.slice(range[1]).join('\n').trim(),
  ];
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

/** Dónde está la primera tabla cuyo encabezado empieza con `header`. */
function namedTableRange(lines: string[], header: string): [number, number] | null {
  for (let from = 0; ;) {
    const range = tableRange(lines.slice(from));
    if (!range) return null;
    const [start, end] = [from + range[0], from + range[1]];
    if (splitRow(lines[start]!)[0] === header) return [start, end];
    from = end;
  }
}

/** La primera tabla cuyo encabezado empieza con `header`, o null. */
export function findTable(text: string, header: string): MarkdownTable | null {
  const lines = text.split(/\r?\n/);
  const range = namedTableRange(lines, header);
  return range && parseTable(lines.slice(...range).join('\n'));
}

/** El texto sin su primera tabla cuyo encabezado empieza con `header`. */
export function withoutTable(text: string, header: string): string {
  const lines = text.split(/\r?\n/);
  const range = namedTableRange(lines, header);
  return range ? [...lines.slice(0, range[0]), ...lines.slice(range[1])].join('\n') : text;
}

export function removeSection(text: string, heading: string): string {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return text;
  return [...lines.slice(0, range[0]), ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}
