/** Catálogo completo de eventos y exportaciones con filtro. En la carpeta de notas todo es `.md`. */
import { getProperty, listProperties, type GtmPropertyRecord } from '../gtm/client.js';
import { listVocabulary } from '../gtm/knowledge.js';
import { AppError } from '../lib/errors.js';
import { cleanForReport } from '../lib/redact.js';
import { readState } from '../store/state.js';
import { writeTextAtomic } from '../store/atomic-file.js';
import { renderTable, writeSectionTable, type MarkdownTable } from '../store/markdown.js';
import { clientNotePath, noteHeader, updateNote } from '../store/notes.js';
import { reportPath } from '../store/reports.js';
import { EVENT_STATE_LABEL } from './states.js';
import { queryFilteredCatalog, readPropertyCatalog, type CatalogFilters, type CatalogRow } from './query.js';

const HEADERS = ['Evento', 'Qué mide', 'Plataforma', 'Tag', 'Se activa con', 'Datos', 'Estado', 'Fecha de cambio', 'Salud', 'Versión'];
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
  const order = Object.keys(EVENT_STATE_LABEL);
  const sorted = [...rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.eventName.localeCompare(b.eventName, 'es'));
  return {
    headers: [...(withProperty ? ['Propiedad'] : []), ...HEADERS],
    rows: sorted.map((row) =>
      [
        ...(withProperty ? [row.propertyAlias] : []),
        row.eventName,
        meaning.get(row.eventName) ?? 'Sin describir',
        row.platform,
        // El evento puede seguir activo con uno de sus tags en pausa.
        row.paused && row.status !== 'paused' ? `${row.tagName} (${EVENT_STATE_LABEL.paused.toLowerCase()})` : row.tagName,
        activation(row),
        dataOf(row),
        row.statusText,
        row.stateSince?.slice(0, 10) ?? '',
        row.healthText ?? '',
        row.containerVersionId,
      ].map(cleanForReport)
    ),
  };
}

/** Una foto de lo que pasa el filtro, en los informes de cada cliente: sin propiedad, uno por cliente. */
export async function gtm_export_catalog(filters: CatalogFilters): Promise<{ files: string[]; events: number }> {
  const rows = await queryFilteredCatalog(filters);
  const { propertyAlias } = filters;
  const properties = propertyAlias ? [await getProperty(propertyAlias)] : await listProperties();
  const files: string[] = [];
  for (const client of new Set(properties.map((property) => property.client))) {
    const own = new Set(properties.filter((property) => property.client === client).map((property) => property.alias));
    const mine = rows.filter((row) => own.has(row.propertyAlias));
    const file = reportPath('catalog', client, propertyAlias);
    const table = mine.length > 0 ? renderTable(await tableOf(mine, !propertyAlias)) : 'Ningún evento cumple el filtro.';
    writeTextAtomic(file, `# Catálogo de eventos\n\nLeído de Google Tag Manager el ${new Date().toISOString().slice(0, 10)}. Eventos: ${mine.length}.\n\n${table}\n`);
    files.push(file);
  }
  return { files, events: rows.length };
}

const CATALOG_INTRO =
  'Los eventos de Google Tag Manager, publicados o aprobados por publicar, con una tabla por propiedad. El plugin reescribe las tablas: para cambiar qué significa un dato, edita parameters.md; para describir un evento, glossary.md.';

export interface SavedCatalog {
  files: string[];
  events: number;
  /** Propiedades que no se pudieron leer: su tabla anterior queda igual. */
  notUpdated: Array<{ propertyAlias: string; reason: string }>;
}

/** Deja al día `<Cliente>/catalog.md`. La fecha de la nota vale para todo el cliente: se actualiza completo. */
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
        const { rows } = await readPropertyCatalog(property, { full: true });
        tables.push([property.alias, await tableOf(rows)]);
        result.events += rows.filter((row) => row.isLive).length;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        result.notUpdated.push({ propertyAlias: property.alias, reason: error.message });
      }
    }
    if (tables.length === 0) continue;
    const file = clientNotePath(name, 'catalog');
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
