/**
 * Endpoints del Catálogo de eventos: listado (tabla/lista intercambiable en
 * la interfaz), con filtros por propiedad/estado/rango de fecha/búsqueda por nombre
 * (REQUIREMENTS.md "⑤"). Ver DATABASE.md, tabla published_events_catalog,
 * y src/catalog/query.ts para la construcción de la query en sí (compartida
 * con gtm_export_catalog). Es de solo lectura salvo un único carve-out
 * deliberado (PUT .../parameters/:name, al final de este archivo) — el
 * resto se llena automáticamente vía src/catalog/reconcile.ts como efecto
 * secundario de gtm_publish_version/gtm_rollback_to_version, nunca a mano.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { queryFilteredCatalog, type CatalogFilters, type CatalogRow } from './query.js';
import { attachHealth, type CatalogRowWithHealth } from './validation/health.js';
import { EVENT_STATUSES, type EventStatus } from './validation/status.js';
import { exportsDirFor, gtm_export_catalog } from './export.js';
import { updateCatalogParameterDescription } from './update-parameter-description.js';
import { AppError } from '../lib/errors.js';
import { authorize } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { listAccessibleProperties } from '../access/property-access.js';

type CatalogQuerystring = {
  status?: string;
  health?: string;
  sinceDate?: string;
  untilDate?: string;
  search?: string;
  containerVersionId?: string;
  missingDescription?: string;
};

/**
 * Validación de los filtros de la querystring. Antes `status` se pasaba con un
 * cast (`query.status as CatalogFilters['status']`) y las fechas iban crudas a
 * `new Date(...)`: un `?status=loquesea` filtraba por un estado inexistente en
 * silencio y un `?sinceDate=basura` producía un `Invalid Date` (hallazgo de
 * auditoría 2026-09-18). Ahora fallan con `VALIDATION_ERROR`.
 *
 * Las fechas son `yyyy-MM-dd` (es lo que manda `date-range-filter.tsx`).
 */
const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener el formato yyyy-MM-dd')
  .refine((value) => !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime()), 'Fecha inválida');

const catalogQuerySchema = z.object({
  status: z.enum(['active', 'rolled_back']).optional(),
  sinceDate: isoDateSchema.optional(),
  untilDate: isoDateSchema.optional(),
  search: z.string().optional(),
  containerVersionId: z.string().optional(),
  missingDescription: z.enum(['true', 'false']).optional(),
  propertyAlias: z.string().optional(),
  // Estado de una palabra de la validación en vivo (ver catalog/validation/status.ts).
  health: z.enum(EVENT_STATUSES).optional(),
});

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

export function registerCatalogRoutes(app: FastifyInstance): void {
  // Sirve los archivos generados por gtm_export_catalog. `filename` nunca
  // puede contener separadores de ruta — evita path traversal fuera de
  // exports/. Fuera de /api/* a propósito (server.ts) para que el frontend no tenga
  // que reescribir la URL de `fileUrl` — pero eso NO significa sin sesión:
  // gap real de auditoría de seguridad, cualquiera con el link (compartido,
  // cacheado, en el historial del navegador) podía descargarlo para siempre
  // sin loguearse. Cada persona solo lee su propia carpeta de exportaciones.
  app.get<{ Params: { filename: string } }>('/exports/:filename', async (request, reply) => {
    const session = await requireSession(request);
    const { filename } = request.params;
    if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
      throw new AppError('VALIDATION_ERROR', 'El nombre del archivo no es válido.');
    }
    const extension = filename.split('.').pop() ?? '';
    const contentType = CONTENT_TYPE_BY_EXT[extension];
    if (!contentType) {
      throw new AppError('VALIDATION_ERROR', `El formato de exportación "${extension}" no está disponible.`);
    }

    try {
      // Solo se busca en la carpeta de quien pide: el archivo de otra persona no existe para esta sesión.
      const content = await readFile(join(exportsDirFor(session.userId), filename));
      reply.header('content-type', contentType).header('content-disposition', `attachment; filename="${filename}"`);
      return content;
    } catch {
      throw new AppError('GTM_NOT_FOUND', `No se encontró el archivo exportado "${filename}". Vuelve a exportar el catálogo.`);
    }
  });

  app.get<{ Params: { propertyAlias: string }; Querystring: CatalogQuerystring }>(
    '/api/properties/:propertyAlias/catalog',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const { health, ...filters } = toFilters(request.query);
      return withHealthFilter(await queryFilteredCatalog({ ...filters, propertyAlias }), health);
    }
  );

  /**
   * Vista cross-propiedad del catálogo (REQUIREMENTS.md "⑤": "Buscador y
   * filtros por propiedad, estado, y rango de fecha") — la de arriba
   * siempre acota a una propiedad por el path; esta permite ver todas a la
   * vez y filtrar por propiedad como un criterio más, no como obligatorio.
   * Nunca sin acotar a las propiedades accesibles (M3, defensa en
   * profundidad) — si además viene `?propertyAlias=`, tiene que ser una de
   * esas, si no, 401 en vez de devolver vacío (más claro para quien integra).
   */
  app.get<{ Querystring: CatalogQuerystring & { propertyAlias?: string } }>('/api/catalog', async (request) => {
    const session = await requireSession(request);
    const accessible = (await listAccessibleProperties(session.userId, session.activeOrganizationId)).map(
      (p) => p.alias
    );
    const { health, ...filters } = toFilters(request.query);
    if (filters.propertyAlias && !accessible.includes(filters.propertyAlias)) {
      throw new AppError('UNAUTHORIZED', `No tienes acceso a la propiedad "${filters.propertyAlias}".`);
    }
    return withHealthFilter(await queryFilteredCatalog({ ...filters, accessiblePropertyAliases: accessible }), health);
  });

  /**
   * Genera el archivo de export puntual (REQUIREMENTS.md "⑤": "Export
   * buttons a .xlsx, .md, .csv") — `gtm_export_catalog` hasta ahora solo se
   * llamaba desde el tool MCP (para el modelo de IA); no había ruta HTTP
   * que lo disparara desde el frontend. Devuelve `fileUrl` (`/exports/:filename`,
   * arriba en esta misma función), que el frontend sirve bajo la misma ruta
   * relativa vía su propio proxy — no hace falta reescribir la URL. Mismo
   * criterio de acceso que GET /api/catalog, arriba.
   */
  app.post<{ Body: unknown }>('/api/catalog/export', async (request) => {
    const session = await requireSession(request);
    const accessible = (await listAccessibleProperties(session.userId, session.activeOrganizationId)).map(
      (p) => p.alias
    );
    const body = exportBodySchema.parse(request.body);
    const { format, ...filters } = body;
    if (filters.propertyAlias && !accessible.includes(filters.propertyAlias)) {
      throw new AppError('UNAUTHORIZED', `No tienes acceso a la propiedad "${filters.propertyAlias}".`);
    }
    return gtm_export_catalog({ ...filters, accessiblePropertyAliases: accessible, ownerId: session.userId }, format);
  });

  /**
   * Único carve-out a "el catálogo es de solo lectura" (ver comentario del
   * encabezado): agregar/corregir la descripción de un parámetro puntual.
   * Nunca borra — `descriptionBodySchema` exige texto no vacío, y
   * updateCatalogParameterDescription no tiene ninguna otra forma de
   * escribir esta columna.
   */
  app.put<{ Params: { propertyAlias: string; id: string; name: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/catalog/:id/parameters/:name',
    async (request) => {
      const { propertyAlias, id, name } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const { description } = descriptionBodySchema.parse(request.body);
      return updateCatalogParameterDescription(propertyAlias, id, name, description);
    }
  );
}

const exportBodySchema = z.object({
  propertyAlias: z.string().optional(),
  status: z.enum(['active', 'rolled_back']).optional(),
  sinceDate: isoDateSchema.optional(),
  untilDate: isoDateSchema.optional(),
  search: z.string().optional(),
  // Sin esto la exportación ignoraba el filtro "Incompleto" de la pantalla.
  missingDescription: z.boolean().optional(),
  format: z.enum(['xlsx', 'csv']),
});

const descriptionBodySchema = z.object({
  // El único punto que garantiza "nunca se borra" — no una convención de UI.
  description: z.string().trim().min(1, 'La descripción no puede quedar vacía'),
});

/**
 * Cada fila sale con su estado de salud (`health`, ver
 * catalog/validation/health.ts) y, si se pidió, filtrada por ese estado. El
 * filtro se aplica después de la consulta: el estado combina la validación en
 * vivo, el Monitoreo de GA4 y la corrección abierta, y no es una columna.
 */
async function withHealthFilter(rows: CatalogRow[], health: EventStatus | undefined): Promise<CatalogRowWithHealth[]> {
  const enriched = await attachHealth(rows);
  return health ? enriched.filter((row) => row.health?.status === health) : enriched;
}

function toFilters(query: CatalogQuerystring & { propertyAlias?: string }): CatalogFilters & { health?: EventStatus } {
  const parsed = catalogQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Los filtros del catálogo no son válidos.');
  }
  return {
    propertyAlias: parsed.data.propertyAlias,
    status: parsed.data.status,
    sinceDate: parsed.data.sinceDate,
    untilDate: parsed.data.untilDate,
    search: parsed.data.search,
    containerVersionId: parsed.data.containerVersionId,
    missingDescription: parsed.data.missingDescription === 'true',
    health: parsed.data.health,
  };
}
