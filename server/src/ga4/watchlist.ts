/** Eventos que la persona eligió vigilar, en `<Cliente>/monitoring.md`. El monitoreo revisa solo estos. */
import type { GtmPropertyRecord } from '../gtm/client.js';
import { readSectionTable, writeSectionTable } from '../store/markdown.js';
import { clientNotePath, noteHeader, readNote, updateNote } from '../store/notes.js';

export interface WatchedEvent {
  eventName: string;
  reason: string;
}

type Property = Pick<GtmPropertyRecord, 'alias' | 'client'>;

const HEADERS = ['Evento', 'Por qué importa'];
const INTRO =
  'Los eventos que quieres vigilar, con una tabla por propiedad. El monitoreo revisa solo estos. Puedes agregar o quitar filas; el nombre va igual que en catalog.md.';

const file = (client: string) => clientNotePath(client, 'monitoring');

const bare = (name = '') => name.replace(/`/g, '').trim();

function rowsOf(text: string, alias: string): WatchedEvent[] {
  const events = new Map<string, WatchedEvent>();
  for (const [name = '', reason = ''] of readSectionTable(text, alias, HEADERS)?.rows ?? []) {
    const eventName = bare(name);
    if (eventName) events.set(eventName, { eventName, reason });
  }
  return [...events.values()];
}

export function readWatchlist({ alias, client }: Property): WatchedEvent[] {
  const text = readNote(file(client));
  return text === null ? [] : rowsOf(text, alias);
}

export function changeWatchlist(
  { alias, client }: Property,
  add: ReadonlyArray<{ eventName: string; reason?: string }>,
  remove: readonly string[]
): WatchedEvent[] {
  let result: WatchedEvent[] = [];
  const removed = new Set(remove);
  updateNote(file(client), noteHeader('Monitoreo', INTRO), (text) => {
    const table = readSectionTable(text, alias, HEADERS) ?? { headers: HEADERS, rows: [] };
    // Las demás filas y columnas son de la persona: quedan como estaban.
    const rows = table.rows.filter(([name]) => !removed.has(bare(name)));
    for (const { eventName, reason } of add) {
      const known = rows.filter(([name]) => bare(name) === eventName);
      if (known.length === 0) rows.push([`\`${eventName}\``, reason ?? '', ...table.headers.slice(2).map(() => '')]);
      else if (reason !== undefined) for (const row of known) row[1] = reason;
    }
    const next = writeSectionTable(text, alias, { headers: table.headers, rows });
    result = rowsOf(next, alias);
    return next;
  });
  return result;
}
