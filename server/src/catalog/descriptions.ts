/** Descripciones de los parámetros de cada evento, en `<Cliente>/parameters.md`. */
import { readSectionTable, writeSectionTable } from '../store/markdown.js';
import { clientNotePath, noteHeader, readNote, updateNote } from '../store/notes.js';

const HEADERS = ['Evento', 'Parámetro', 'Descripción'];
const INTRO =
  'Qué significa cada parámetro de los eventos publicados. Hay una tabla por propiedad y puedes corregir las descripciones.';

const file = (client: string) => clientNotePath(client, 'parameters');
const bare = (value = '') => value.replace(/`/g, '').trim();

function rowsOf(text: string, alias: string): string[][] {
  let event = '';
  return (readSectionTable(text, alias, HEADERS)?.rows ?? []).map(([name, parameter, description = '', ...own]) => {
    // Una celda vacía continúa el evento de la fila anterior.
    event = bare(name) || event;
    return [event, bare(parameter), description, ...own];
  });
}

export function readDescriptions(client: string, alias: string): Map<string, string> {
  const text = readNote(file(client));
  return new Map(
    text === null
      ? []
      : rowsOf(text, alias)
          .filter((row) => row[2])
          .map(([event, parameter, description]) => [`${event}\n${parameter}`, description!])
  );
}

export function saveDescription(
  client: string,
  alias: string,
  event: string,
  parameter: string,
  description: string
): void {
  updateNote(file(client), noteHeader('Eventos', INTRO), (text) => {
    const headers = readSectionTable(text, alias, HEADERS)?.headers ?? HEADERS;
    const rows = rowsOf(text, alias);
    const known = rows.filter((row) => row[0] === event && row[1] === parameter);
    for (const row of known) row[2] = description;
    if (known.length === 0) rows.push([event, parameter, description, ...headers.slice(3).map(() => '')]);
    rows.sort((a, b) => a[0]!.localeCompare(b[0]!) || a[1]!.localeCompare(b[1]!));
    return writeSectionTable(text, alias, {
      headers,
      rows: rows.map(([a, b, ...rest]) => [a && `\`${a}\``, b && `\`${b}\``, ...rest] as string[]),
    });
  });
}
