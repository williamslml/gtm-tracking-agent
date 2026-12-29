/** El resumen de lo implementado desde un archivo que mandaron, para el equipo que comparte la carpeta del cliente. */
import { getProperty } from '../gtm/client.js';
import { cleanForReport } from '../lib/redact.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { renderTable } from '../store/markdown.js';
import { reportPath } from '../store/reports.js';

export const IMPLEMENTATION_STATUSES = {
  created: 'creada',
  existing: 'ya existía',
  extended: 'extendida',
  failed: 'no se pudo',
  missing: 'falta un dato',
} as const;

export interface ImplementationRow {
  row: string;
  event: string;
  status: keyof typeof IMPLEMENTATION_STATUSES;
  detail?: string;
  tested?: boolean;
  note?: string;
}

/** La consulta de una dirección puede traer un correo o un token. */
const clean = (text: string) => cleanForReport(text.replace(/(https?:\/\/[^\s?#]+)[?#][^\s,;)]*/g, '$1'));
const oneLine = (text: string) => clean(text).replace(/\s+/g, ' ').trim();

export function renderImplementation(propertyAlias: string, source: string, rows: ImplementationRow[], date: string): string {
  const totals = Object.entries(IMPLEMENTATION_STATUSES).flatMap(([status, label]) => {
    const total = rows.filter((item) => item.status === status).length;
    return total > 0 ? [`- ${label}: ${total}`] : [];
  });
  const table = renderTable({
    headers: ['Fila', 'Evento', 'Resultado', 'Detalle', 'Probado', 'Nota'],
    rows: rows.map((item) => [
      clean(item.row),
      clean(item.event),
      IMPLEMENTATION_STATUSES[item.status],
      clean(item.detail ?? ''),
      item.tested === undefined ? '' : item.tested ? 'sí' : 'no',
      clean(item.note ?? ''),
    ]),
  });
  return [
    `# Implementación desde archivo · ${propertyAlias}`,
    `Archivo: ${oneLine(source)}\nFecha: ${date}`,
    totals.join('\n'),
    table,
    'Es lo que quedó al escribir este resumen. Nada de esto llega al sitio hasta que se publique.\n',
  ].join('\n\n');
}

export async function saveImplementationReport(propertyAlias: string, source: string, rows: ImplementationRow[]) {
  const { alias } = await getProperty(propertyAlias);
  const file = await reportPath('implementation', alias);
  writeTextAtomic(file, renderImplementation(alias, source, rows, new Date().toISOString().slice(0, 10)));
  return { file, rows: rows.length };
}
