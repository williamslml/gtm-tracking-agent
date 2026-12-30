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
  return tableFrom(lines, range[0], range[0] + 2, range[1]);
}

/** Una fila más larga que el encabezado abre una columna sin título: esas celdas son de la persona. */
function tableFrom(lines: string[], header: number, from: number, to: number): MarkdownTable {
  const titles = splitRow(lines[header]!);
  const rows = lines
    .slice(from, to)
    .map(splitRow)
    .filter((cells) => cells.some(Boolean));
  const width = Math.max(titles.length, ...rows.map((cells) => cells.findLastIndex(Boolean) + 1));
  const fill = (cells: string[]) => Array.from({ length: width }, (_, i) => cells[i] ?? '');
  return { headers: fill(titles), rows: rows.map(fill) };
}

const plainTitle = (title: string) =>
  title
    .normalize('NFD')
    .replace(/[\p{M}`*_]/gu, '')
    .trim()
    .toLowerCase();

interface OwnRange {
  start: number;
  /** Su primera fila. */
  from: number;
  end: number;
}

/**
 * Dónde está la tabla del plugin en una sección, por sus títulos: la persona pudo poner otra antes. Se
 * reconoce también si se borró la línea de guiones, con todos sus títulos en orden.
 */
function ownTableRange(lines: string[], headers: readonly string[]): OwnRange | null {
  const fenced = fencedLines(lines);
  const wanted = headers.map(plainTitle);
  let best: (OwnRange & { score: number }) | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i] || !lines[i]!.includes('|')) continue;
    const titles = splitRow(lines[i]!).map(plainTitle);
    const score = wanted.filter((title) => titles.includes(title)).length;
    const hasSeparator = isSeparator(lines[i + 1] ?? '');
    const isWhole = score === wanted.length && wanted.every((title, k) => titles[k] === title);
    if (!hasSeparator && !isWhole) continue;
    const from = i + (hasSeparator ? 2 : 1);
    const isOpen = !lines[i]!.trim().startsWith('|');
    let end = from;
    while (lines[end]?.trim().startsWith('|') || (isOpen && lines[end]?.includes('|'))) end++;
    if ((titles[0] === wanted[0] || score * 2 >= wanted.length) && score > (best?.score ?? 0))
      best = { start: i, from, end, score };
    i = end - 1;
  }
  return best;
}

/**
 * La tabla del plugin dentro de un texto, con sus columnas primero y en su orden, y después las que agregó
 * la persona. Una columna con otro título en el lugar de una del plugin es la misma.
 */
export function readOwnTable(text: string, headers: readonly string[]): MarkdownTable | null {
  const lines = text.split(/\r?\n/);
  const range = ownTableRange(lines, headers);
  if (!range) return null;
  const table = tableFrom(lines, range.start, range.from, range.end);
  const titles = table.headers.map(plainTitle);
  const named = headers.map((header) => titles.indexOf(plainTitle(header)));
  const own = named.map((column, i) => (column < 0 && i < titles.length && !named.includes(i) ? i : column));
  const order = [...own, ...titles.map((_, i) => i).filter((i) => !own.includes(i))];
  return {
    headers: order.map((column, i) => table.headers[column] ?? headers[i]!),
    rows: table.rows.map((row) => order.map((column) => row[column] ?? '')),
  };
}

/** La tabla del plugin con sus columnas en el orden en que están escritas. */
export function writtenSectionTable(text: string, heading: string, headers: readonly string[]): MarkdownTable | null {
  const lines = (readSection(text, heading) ?? '').split(/\r?\n/);
  const range = ownTableRange(lines, headers);
  return range && tableFrom(lines, range.start, range.from, range.end);
}

export const readSectionTable = (text: string, heading: string, headers: readonly string[]): MarkdownTable | null =>
  readOwnTable(readSection(text, heading) ?? '', headers);

function sectionRange(lines: string[], heading: string): [number, number] | null {
  const fenced = fencedLines(lines);
  let start = -1;
  for (const [i, line] of lines.entries()) {
    if (fenced[i] || !/^##?\s/.test(line)) continue;
    // Un título de primer nivel también la cierra: lo que sigue ya es otra parte de la nota.
    if (start >= 0) return [start, i];
    if (line.startsWith('##') && line.replace(/^##\s+/, '').trim() === heading) start = i;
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

/** Cambia solo la tabla del plugin en la sección; conserva el texto y las tablas que la persona puso alrededor. */
export function writeSectionTable(text: string, heading: string, table: MarkdownTable, intro = ''): string {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  const range = sectionRange(lines, heading);
  const rendered = renderTable(table).split('\n');
  if (!range) return [...lines, '', `## ${heading}`, '', ...(intro ? [intro, ''] : []), ...rendered, ''].join('\n');
  const body = lines.slice(range[0] + 1, range[1]);
  const previous = ownTableRange(body, table.headers);
  let next: string[];
  if (!previous) next = ['', ...body.filter((line, i) => line.trim() || i > 0), '', ...rendered, ''];
  else {
    next = [...body.slice(0, previous.start), ...rendered, ...body.slice(previous.end)];
    if (next.at(-1)?.trim()) next.push('');
  }
  return [...lines.slice(0, range[0] + 1), ...next, ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}

/**
 * La tabla nueva con lo que la persona agregó a la anterior (de `readOwnTable`): sus filas y sus columnas.
 * `isOwn` dice qué filas escribe el plugin; esas se reemplazan o desaparecen.
 */
export function keepAdditions(
  previous: MarkdownTable | null,
  next: MarkdownTable,
  isOwn: (name: string) => boolean
): MarkdownTable {
  if (!previous) return next;
  const extra = previous.headers.slice(next.headers.length);
  const keyOf = (row: string[]) => row[0]!.replace(/`/g, '').trim();
  const before = (row: string[]) =>
    previous.rows.find((old) => keyOf(old) === keyOf(row)) ??
    previous.rows.find((old) => keyOf(old).toLowerCase() === keyOf(row).toLowerCase());
  return {
    headers: [...next.headers, ...extra],
    rows: [
      ...next.rows.map((row) => [...row, ...extra.map((_, i) => before(row)?.[next.headers.length + i] ?? '')]),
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

/** Quita la tabla del plugin y, si no queda nada de la persona, también la sección. */
export function removeSectionTable(text: string, heading: string, headers: readonly string[]): string {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return text;
  const body = lines.slice(range[0] + 1, range[1]);
  const own = ownTableRange(body, headers);
  const rest = own ? [...body.slice(0, own.start), ...body.slice(own.end)] : body;
  if (!rest.some((line) => line.trim())) return removeSection(text, heading);
  return writeSection(text, heading, () => rest.join('\n').replace(/\n{3,}/g, '\n\n'));
}

export function removeSection(text: string, heading: string): string {
  const lines = text.split(/\r?\n/);
  const range = sectionRange(lines, heading);
  if (!range) return text;
  return [...lines.slice(0, range[0]), ...lines.slice(range[1])].join('\n').replace(/\s+$/, '') + '\n';
}
