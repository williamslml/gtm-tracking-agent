/**
 * gtm_export_catalog — exportación puntual a .xlsx / .csv.
 * Snapshot en el momento, no sincronizado (ver ARCHITECTURE.md,
 * "por qué se descartó Google Sheets como fuente sincronizada").
 *
 * No hay ninguna librería de xlsx elegida en TECH_STACK.md — es un gap real
 * del diseño original (mismo tipo de gap que `approval_records` en Fase 5).
 * Se usa `exceljs` (MIT, bien mantenida) y se deja anotado en TECH_STACK.md.
 *
 * Los archivos generados se guardan en `exports/` (gitignored, ver
 * .gitignore) y se sirven vía GET /exports/:filename (src/catalog/routes.ts)
 * — no hay integración con almacenamiento en la nube todavía, ningún
 * documento la pide.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { queryFilteredCatalog, type CatalogFilters, type CatalogRow } from './query.js';
import { AppError } from '../lib/errors.js';

export type { CatalogFilters };
export type CatalogExportFormat = 'xlsx' | 'csv';

// En escritorio, junto a la base del perfil del usuario y nunca en la carpeta de instalación.
const EXPORTS_DIR = join(process.env.GTM_AGENT_DATA_DIR ?? process.cwd(), 'exports');

function parametersSummary(row: CatalogRow): string {
  const params = row.parameters as Array<{ name?: string; key?: string; type?: string }> | null;
  if (!Array.isArray(params) || params.length === 0) return '';
  return params.map((p) => `${p.name ?? p.key ?? '?'} (${p.type ?? 'desconocido'})`).join(', ');
}

/** Un archivo exportado vale por un día: después se borra. */
const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;

/** Carpeta de las exportaciones de una persona. El nombre no revela su identificador. */
export function exportsDirFor(ownerId: string): string {
  return join(EXPORTS_DIR, createHash('sha256').update(ownerId, 'utf8').digest('hex').slice(0, 32));
}

async function prepareOwnerDir(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const now = Date.now();
  for (const name of await readdir(directory)) {
    const file = join(directory, name);
    const info = await stat(file).catch(() => null);
    if (info && now - info.mtimeMs > EXPORT_TTL_MS) await rm(file, { force: true });
  }
}

async function writeXlsx(rows: CatalogRow[], filePath: string): Promise<void> {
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
      parameters: parametersSummary(row),
      status: row.status,
      propertyAlias: row.propertyAlias,
      publishedAt: row.publishedAt.toISOString(),
      containerVersionId: row.containerVersionId,
    });
  }
  await workbook.xlsx.writeFile(filePath);
}

/**
 * Los nombres vienen de GTM, que edita cualquiera con acceso al contenedor: una
 * celda que empieza con `=`, `+`, `-`, `@` o un tabulador se abriría como
 * fórmula en Excel o Sheets. Se antepone `'` para que quede como texto.
 */
export function csvEscape(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

async function writeCsv(rows: CatalogRow[], filePath: string): Promise<void> {
  const header = ['Evento', 'Tag', 'Trigger', 'Condición', 'Parámetros', 'Estado', 'Propiedad', 'Publicado', 'Versión'];
  const lines = [header.join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.eventName,
        row.tagName,
        row.triggerName,
        row.triggerCondition,
        parametersSummary(row),
        row.status,
        row.propertyAlias,
        row.publishedAt.toISOString(),
        row.containerVersionId,
      ]
        .map((v) => csvEscape(String(v)))
        .join(',')
    );
  }
  await writeFile(filePath, lines.join('\n'), 'utf-8');
}

const EXTENSION_BY_FORMAT: Record<CatalogExportFormat, string> = { xlsx: 'xlsx', csv: 'csv' };

export async function gtm_export_catalog(
  filters: CatalogFilters,
  format: CatalogExportFormat
): Promise<{ fileUrl: string }> {
  // Sin dueño no hay quién pueda descargarlo: se rechaza antes de consultar nada.
  if (!filters.ownerId) throw new AppError('VALIDATION_ERROR', 'No se pudo identificar quién pide la exportación.');
  const rows = await queryFilteredCatalog(filters);
  const directory = exportsDirFor(filters.ownerId);
  await prepareOwnerDir(directory);

  const filename = `catalogo-${filters.propertyAlias ?? 'todas'}-${randomUUID()}.${EXTENSION_BY_FORMAT[format]}`;
  const filePath = join(directory, filename);

  if (format === 'xlsx') await writeXlsx(rows, filePath);
  else await writeCsv(rows, filePath);

  return { fileUrl: `/exports/${filename}` };
}
