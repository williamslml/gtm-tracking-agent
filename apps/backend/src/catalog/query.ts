/**
 * Filtro compartido sobre `published_events_catalog` — usado tanto por
 * `gtm_export_catalog` (src/catalog/export.ts) como por las rutas de
 * lectura del catálogo (src/catalog/routes.ts), para no duplicar la
 * construcción de la query en dos lugares.
 *
 * `sinceDate`/`untilDate` arman un rango de fecha (REQUIREMENTS.md "⑤":
 * "Buscador y filtros por propiedad, estado, y rango de fecha"); `search`
 * es una búsqueda por substring sobre `eventName`, sin distinguir
 * mayúsculas/minúsculas (`LIKE` de SQLite ya es case-insensitive para ASCII).
 */
import { and, desc, eq, gte, inArray, like, lte, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { publishedEventsCatalog } from '../db/schema.js';
import type { CatalogParameter } from '../gtm/parameter-mapper.js';

export interface CatalogFilters {
  propertyAlias?: string;
  status?: 'active' | 'rolled_back';
  sinceDate?: string; // ISO date, inclusive
  untilDate?: string; // ISO date, inclusive
  search?: string; // substring sobre eventName
  /** Detalle de una versión puntual del Historial (history-detail-dialog.tsx) — qué eventos se publicaron en ese container_version_id. */
  containerVersionId?: string;
  /** Filas con al menos un parámetro sin `description` — sentinel "Incompleto" del selector de Estado en catalog-panel.tsx, no un status real. Se aplica en JS después de la query (ver abajo), no con SQL de JSON: el volumen real de esta tabla (una organización) no lo justifica. */
  missingDescription?: boolean;
  /**
   * Solo la usan las rutas HTTP (src/catalog/routes.ts, M3 enforcement) —
   * `gtm_query_catalog` (tool MCP, API.md) nunca la pasa, su propio
   * enforcement es distinto (ver src/ai/chat.ts, restrictToolsToAccessibleProperties,
   * y la nota ahí sobre por qué una consulta cross-propiedad del chat queda
   * fuera de ese mecanismo por ahora). Cuando está presente, acota SIEMPRE
   * el resultado a esas propiedades, incluso si `propertyAlias` también
   * viene seteado — es la fuente de verdad de qué puede ver la sesión.
   */
  accessiblePropertyAliases?: string[];
  /** Quién pide la exportación: solo esa persona puede descargar el archivo. Lo pone el servidor, nunca el modelo. */
  ownerId?: string;
}

export type CatalogRow = typeof publishedEventsCatalog.$inferSelect;

/**
 * Extremos REALES del día, no su medianoche.
 *
 * `new Date('2026-09-18')` es `2026-09-18T00:00:00Z`: usado como `untilDate`
 * excluía todo lo publicado ESE día (el rango que el usuario veía en la UI era
 * [desde 00:00, hasta 00:00], o sea el día final nunca entraba — hallazgo de
 * auditoría 2026-09-18). Mismo criterio de día completo para `sinceDate`, que
 * ya arrancaba en medianoche.
 */
function startOfDay(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

function endOfDay(isoDate: string): Date {
  return new Date(`${isoDate}T23:59:59.999Z`);
}

export async function queryFilteredCatalog(filters: CatalogFilters): Promise<CatalogRow[]> {
  const conditions: SQL[] = [];
  if (filters.propertyAlias) conditions.push(eq(publishedEventsCatalog.propertyAlias, filters.propertyAlias));
  if (filters.accessiblePropertyAliases)
    conditions.push(inArray(publishedEventsCatalog.propertyAlias, filters.accessiblePropertyAliases));
  if (filters.status) conditions.push(eq(publishedEventsCatalog.status, filters.status));
  if (filters.sinceDate) conditions.push(gte(publishedEventsCatalog.publishedAt, startOfDay(filters.sinceDate)));
  if (filters.untilDate) conditions.push(lte(publishedEventsCatalog.publishedAt, endOfDay(filters.untilDate)));
  if (filters.search) conditions.push(like(publishedEventsCatalog.eventName, `%${filters.search}%`));
  if (filters.containerVersionId)
    conditions.push(eq(publishedEventsCatalog.containerVersionId, filters.containerVersionId));

  const query = db.select().from(publishedEventsCatalog);
  const filtered = conditions.length > 0 ? query.where(and(...conditions)) : query;
  const rows = await filtered.orderBy(desc(publishedEventsCatalog.publishedAt));

  if (!filters.missingDescription) return rows;
  return rows.filter((row) =>
    ((row.parameters as CatalogParameter[] | null) ?? []).some((parameter) => !parameter.description)
  );
}

/**
 * REQUIREMENTS.md 1.4/16.7: "responder preguntas sobre lo publicado
 * directamente en el chat, sin tener que abrir el catálogo" — hasta acá
 * `gtm_export_catalog` (src/catalog/export.ts) era la única tool MCP
 * relacionada con el catálogo, y solo genera un archivo; el modelo no
 * tenía forma de leer las filas para responder. Mismas filas que expone
 * el Catálogo de eventos (③), sin paginar (ver API.md sección 6).
 */
export type CatalogEntry = CatalogRow;

export async function gtm_query_catalog(filters: CatalogFilters): Promise<CatalogEntry[]> {
  return queryFilteredCatalog(filters);
}
