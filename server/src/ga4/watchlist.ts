/** Eventos que la persona eligió vigilar, en `<Cliente>/monitoring.md`. El monitoreo revisa solo estos. */
import type { GtmPropertyRecord } from '../gtm/client.js';
import { parseTable, readSection, writeSectionTable } from '../store/markdown.js';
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

function rowsOf(text: string, alias: string): WatchedEvent[] {
  const events = new Map<string, WatchedEvent>();
  for (const [name = '', reason = ''] of parseTable(readSection(text, alias) ?? '')?.rows ?? []) {
    const eventName = name.replace(/`/g, '').trim();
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
  updateNote(file(client), noteHeader('Monitoreo', INTRO), (text) => {
    const events = new Map(rowsOf(text, alias).map((event) => [event.eventName, event]));
    for (const eventName of remove) events.delete(eventName);
    // Sin motivo nuevo se conserva el que ya tenía.
    for (const { eventName, reason } of add)
      events.set(eventName, { eventName, reason: reason ?? events.get(eventName)?.reason ?? '' });
    result = [...events.values()];
    return writeSectionTable(text, alias, {
      headers: HEADERS,
      rows: result.map((event) => [`\`${event.eventName}\``, event.reason]),
    });
  });
  return result;
}
