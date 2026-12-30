/** El resumen de lo implementado desde un archivo que mandaron, para el equipo que comparte la carpeta del cliente. */
import { getProperty } from '../gtm/client.js';
import { redactSecrets } from '../lib/redact.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { inertLine, inertText, renderTable } from '../store/markdown.js';
import { reportPath } from '../store/reports.js';
import { localDay } from '../store/today.js';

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

const oneLine = (text: string) => inertLine(redactSecrets(text));
const cell = (text = '') => inertText(redactSecrets(text));

export function renderImplementation(
  propertyAlias: string,
  source: string,
  rows: ImplementationRow[],
  date: string
): string {
  const totals = Object.entries(IMPLEMENTATION_STATUSES).flatMap(([status, label]) => {
    const total = rows.filter((item) => item.status === status).length;
    return total > 0 ? [`- ${label}: ${total}`] : [];
  });
  const table = renderTable({
    headers: ['Fila', 'Evento', 'Resultado', 'Detalle', 'Probado', 'Nota'],
    rows: rows.map((item) => [
      cell(item.row),
      cell(item.event),
      IMPLEMENTATION_STATUSES[item.status],
      cell(item.detail),
      item.tested === undefined ? '' : item.tested ? 'sí' : 'no',
      cell(item.note),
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
  const { alias, client } = await getProperty(propertyAlias);
  const file = reportPath('implementation', client, alias);
  writeTextAtomic(file, renderImplementation(alias, source, rows, localDay()));
  return { file, rows: rows.length };
}
