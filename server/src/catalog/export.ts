/** Catálogo completo de eventos y exportaciones con filtro. En la carpeta de notas todo es `.md`. */
import { getProperty, listProperties, type GtmPropertyRecord } from '../gtm/client.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { AppError } from '../lib/errors.js';
import { cleanForReport } from '../lib/redact.js';
import { readState } from '../store/state.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { renderTable, writeSectionTable, type MarkdownTable } from '../store/markdown.js';
import { clientPath, noteHeader, updateNote } from '../store/notes.js';
import { reportPath } from '../store/reports.js';
import { queryFilteredCatalog, readPropertyCatalog, type CatalogFilters, type CatalogRow } from './query.js';

const HEADERS = ['Evento', 'Qué mide', 'Plataforma', 'Tag', 'Se activa con', 'Datos', 'Estado', 'Versión'];
const STATUS = { active: 'Publicado', removed: 'Ya no está publicado' } as const;
/** Configuración del tag, no datos del evento. */
const SETTINGS = new Set(['eventName', 'measurementId', 'measurementIdOverride', 'sendEcommerceData', 'getEcommerceDataFrom', 'html', 'supportDocumentWrite', 'enhancedUserId']);
const OPERATORS: Record<string, string> = {
  equals: 'es',
  contains: 'contiene',
  startsWith: 'empieza con',
  endsWith: 'termina en',
  matchRegex: 'cumple',
  cssSelector: 'coincide con',
  greater: 'es mayor que',
  greaterOrEquals: 'es mayor o igual que',
  less: 'es menor que',
  lessOrEquals: 'es menor o igual que',
};

interface Condition {
  type?: string;
  parameter?: Array<{ key?: string; value?: string }>;
}

function activation(row: CatalogRow): string {
  if (!row.triggerConditionDetail) return row.triggerName;
  const detail = JSON.parse(row.triggerConditionDetail) as Condition[] | Record<string, Condition[]>;
  const conditions = (Array.isArray(detail) ? detail : Object.values(detail).flat()).map(({ type = '', parameter = [] }) => {
    const value = (key: string) => parameter.find((item) => item.key === key)?.value ?? '';
    return `${value('arg0').replace('{{_event}}', 'Evento')} ${value('negate') === 'true' ? 'no ' : ''}${OPERATORS[type] ?? type} «${value('arg1')}»`;
  });
  return `${row.triggerName}: ${conditions.join(' y ')}`;
}

function dataOf(row: CatalogRow): string {
  const own = row.parameters.filter((parameter) => !SETTINGS.has(parameter.name));
  if (own.length > 0) return own.map(({ name, description }) => (description ? `${name}: ${description}` : name)).join('\n');
  // Con el SDK, los datos van en el código del tag: se conocen por su prueba.
  const config = readState().pendingItems.find((item) => item.id === row.qaItemId)?.qaSpec?.eventConfig as { parameters?: Array<{ key?: string; name?: string }> } | undefined;
  const names = (config?.parameters ?? []).map((parameter) => parameter.key ?? parameter.name).filter(Boolean);
  if (names.length > 0) return names.join('\n');
  return row.tagType === 'html' ? 'En el código del tag' : 'Ninguno';
}

async function tableOf(rows: readonly CatalogRow[], withProperty = false): Promise<MarkdownTable> {
  const meaning = new Map((await listVocabulary()).events.map((event) => [event.name, event.description]));
  const sorted = [...rows].sort((a, b) => a.status.localeCompare(b.status) || a.eventName.localeCompare(b.eventName, 'es'));
  return {
    headers: [...(withProperty ? ['Propiedad'] : []), ...HEADERS],
    rows: sorted.map((row) =>
      [
        ...(withProperty ? [row.propertyAlias] : []),
        row.eventName,
        meaning.get(row.eventName) ?? 'Sin describir',
        row.platform,
        row.tagName,
        activation(row),
        dataOf(row),
        STATUS[row.status],
        row.containerVersionId,
      ].map(cleanForReport)
    ),
  };
}

/** Una foto de lo que pasa el filtro, en la carpeta de informes. */
export async function gtm_export_catalog(filters: CatalogFilters): Promise<{ file: string; events: number }> {
  const rows = await queryFilteredCatalog(filters);
  const file = await reportPath('catalogo', filters.propertyAlias);
  const table = rows.length > 0 ? renderTable(await tableOf(rows, !filters.propertyAlias)) : 'Ningún evento cumple el filtro.';
  writeTextAtomic(file, `# Catálogo de eventos\n\nLeído de Google Tag Manager el ${new Date().toISOString().slice(0, 10)}. Eventos: ${rows.length}.\n\n${table}\n`);
  return { file, events: rows.length };
}

const CATALOG_INTRO =
  'Todos los eventos publicados en Google Tag Manager, con una tabla por propiedad. El plugin reescribe las tablas: para cambiar qué significa un dato, edita eventos.md; para describir un evento, knowledge.md.';

export interface SavedCatalog {
  files: string[];
  events: number;
  /** Propiedades que no se pudieron leer: su tabla anterior queda igual. */
  notUpdated: Array<{ propertyAlias: string; reason: string }>;
}

/** Deja al día `<Cliente>/knowledge/catalogo.md`. La fecha de la nota vale para todo el cliente: se actualiza completo. */
export async function saveCatalog(propertyAlias?: string): Promise<SavedCatalog> {
  const all = await listProperties();
  const client = propertyAlias ? (await getProperty(propertyAlias)).client : null;
  const byClient = new Map<string, GtmPropertyRecord[]>();
  for (const property of all) if (client === null || property.client === client) byClient.set(property.client, [...(byClient.get(property.client) ?? []), property]);

  const result: SavedCatalog = { files: [], events: 0, notUpdated: [] };
  for (const [name, properties] of byClient) {
    const tables: Array<[string, MarkdownTable]> = [];
    for (const property of properties) {
      try {
        const { rows } = await readPropertyCatalog(property, { withRemoved: true });
        tables.push([property.alias, await tableOf(rows)]);
        result.events += rows.filter((row) => row.status === 'active').length;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        result.notUpdated.push({ propertyAlias: property.alias, reason: error.message });
      }
    }
    if (tables.length === 0) continue;
    const file = clientPath(name, 'knowledge', 'catalogo.md');
    updateNote(
      file,
      noteHeader('Catálogo de eventos', CATALOG_INTRO),
      (text) => tables.reduce((next, [alias, table]) => writeSectionTable(next, alias, table), text),
      { isVerified: tables.length === properties.length }
    );
    result.files.push(file);
  }
  return result;
}
