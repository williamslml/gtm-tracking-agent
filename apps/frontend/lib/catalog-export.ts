/**
 * Generación de archivos de export DEL LADO DEL CLIENTE — solo para modo
 * Sandbox (demo-mode.ts). En la app real, "Exportar" pasa por el backend
 * (POST /catalog/export, ver src/catalog/export.ts) porque necesita escribir
 * un archivo servible por URL; en Sandbox no hay backend real al que
 * pegarle, así que el archivo se arma en el browser con las mismas filas
 * que ya se están mostrando y se descarga directo — mismas columnas y
 * mismo criterio que la exportación real, para que el archivo se vea igual.
 */
import ExcelJS from 'exceljs';
import { parametersSummary } from './catalog-format';
import type { CatalogRow } from './types';

const CSV_COLUMNS = [
  'Evento',
  'Tag',
  'Trigger',
  'Condición',
  'Parámetros',
  'Estado',
  'Propiedad',
  'Publicado',
  'Versión',
];

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function rowToCsvFields(row: CatalogRow): string[] {
  return [
    row.eventName,
    row.tagName,
    row.triggerName,
    row.triggerCondition,
    parametersSummary(row.parameters),
    row.status,
    row.propertyAlias,
    row.publishedAt,
    row.containerVersionId,
  ];
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function exportFilename(propertyAlias: string | undefined, extension: string): string {
  return `catalogo-${propertyAlias ?? 'todas'}-${crypto.randomUUID()}.${extension}`;
}

export function downloadCatalogAsCsv(rows: CatalogRow[], propertyAlias: string | undefined): void {
  const lines = [
    CSV_COLUMNS.join(','),
    ...rows.map((row) =>
      rowToCsvFields(row)
        .map((value) => csvEscape(String(value)))
        .join(',')
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  downloadBlob(blob, exportFilename(propertyAlias, 'csv'));
}

export async function downloadCatalogAsXlsx(rows: CatalogRow[], propertyAlias: string | undefined): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Catálogo');
  sheet.columns = [
    { header: 'Evento', key: 'eventName', width: 24 },
    { header: 'Tag', key: 'tagName', width: 28 },
    { header: 'Trigger', key: 'triggerName', width: 24 },
    { header: 'Condición', key: 'triggerCondition', width: 20 },
    { header: 'Parámetros', key: 'parameters', width: 32 },
    { header: 'Estado', key: 'status', width: 14 },
    { header: 'Propiedad', key: 'propertyAlias', width: 16 },
    { header: 'Publicado', key: 'publishedAt', width: 20 },
    { header: 'Versión', key: 'containerVersionId', width: 12 },
  ];
  for (const row of rows) {
    sheet.addRow({
      eventName: row.eventName,
      tagName: row.tagName,
      triggerName: row.triggerName,
      triggerCondition: row.triggerCondition,
      parameters: parametersSummary(row.parameters),
      status: row.status,
      propertyAlias: row.propertyAlias,
      publishedAt: row.publishedAt,
      containerVersionId: row.containerVersionId,
    });
  }
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  downloadBlob(blob, exportFilename(propertyAlias, 'xlsx'));
}
