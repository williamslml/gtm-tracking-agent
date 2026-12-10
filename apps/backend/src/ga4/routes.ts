/**
 * Rutas del Monitoreo GA4, Fase 1 — discovery +
 * CRUD del mapeo GA4↔GTM. Mismo criterio de rol que `base-url`/`description`
 * (`gtm/routes.ts`): lectura `viewer`+, escritura `editor`+ sobre el alias —
 * config operativa de la propiedad, no algo que exija admin de organización.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authorize } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { AppError } from '../lib/errors.js';
import { listAccessibleProperties } from '../access/property-access.js';
import { getGa4Client } from './client.js';
import {
  getGa4PropertyMapping,
  createGa4PropertyMapping,
  updateGa4PropertyMapping,
  deleteGa4PropertyMapping,
  revalidateGa4PropertyMapping,
  listGa4PropertyMappingsForAliases,
} from './property-mapping.js';
import { buildPropertyHealthView, buildGa4Overview, buildEventTrendSeries, buildPropertyMetricsSummary, buildEventSegmentation } from './views.js';

const mappingBodySchema = z.object({ ga4PropertyId: z.string().min(1) });

/** `activeOrganizationId` ya lo exige `requireSession` indirectamente (viene de la sesión) — esto solo lo angosta de `string | null` a `string` para TypeScript, sin un `!`. Igual patrón que `activeOrgId` en `knowledge-routes.ts`. */
function requireActiveOrg(session: { activeOrganizationId: string | null }): string {
  if (!session.activeOrganizationId) {
    throw new AppError('VALIDATION_ERROR', 'Elige una organización activa antes de esta acción.');
  }
  return session.activeOrganizationId;
}

export function registerGa4Routes(app: FastifyInstance): void {
  /**
   * `?hours=` viene del cliente y se usa para restar horas a una fecha: un
   * valor no numérico (`Number('abc')` = `NaN`) llegaba hasta `subHours` y
   * producía `Invalid Date` → `RangeError` → 500 genérico. Se parsea con Zod
   * y se rechaza con `VALIDATION_ERROR` legible.
   */
  const hoursQuerySchema = z.coerce.number().int().min(1).max(168).optional();
  function parseHours(raw: unknown): number | undefined {
    if (raw === undefined) return undefined;
    const parsed = hoursQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', '"hours" tiene que ser un número entero entre 1 y 168.');
    }
    return parsed.data;
  }

  /**
   * Discovery de cuentas/propiedades GA4 visibles para la SA de Monitoreo —
   * alimenta el selector del frontend al configurar un mapeo nuevo. Gateado
   * por el alias (no es información sensible en sí, pero solo tiene sentido
   * pedirla en el flujo de configurar ESA propiedad) — mismo rol `editor`+
   * que crear/editar el mapeo.
   */
  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/ga4/discovery', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'editor');
    const accountSummaries = await getGa4Client().listAccountSummaries();
    return {
      accounts: accountSummaries.map((account) => ({
        name: account.name ?? '',
        displayName: account.displayName ?? '',
        properties: (account.propertySummaries ?? []).map((property) => ({
          // `property.property` viene como "properties/123" — se guarda
          // solo el id numérico, que es lo que espera `ga4PropertyId`.
          propertyId: (property.property ?? '').replace(/^properties\//, ''),
          displayName: property.displayName ?? '',
        })),
      })),
    };
  });

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/ga4/mapping', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return getGa4PropertyMapping(propertyAlias);
  });

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/ga4/mapping',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'editor');
      const body = mappingBodySchema.parse(request.body);
      return createGa4PropertyMapping(requireActiveOrg(session), propertyAlias, body);
    }
  );

  app.put<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/ga4/mapping',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'editor');
      const body = mappingBodySchema.parse(request.body);
      return updateGa4PropertyMapping(requireActiveOrg(session), propertyAlias, body);
    }
  );

  app.delete<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/ga4/mapping', async (request) => {
    const { propertyAlias } = request.params;
    const session = await authorize(request, propertyAlias, 'editor');
    await deleteGa4PropertyMapping(requireActiveOrg(session), propertyAlias);
    return { deleted: true };
  });

  /**
   * "Probar conexión" manual — revalida el cross-check (ancla 8) sin repetir
   * el discovery completo. Mismo mecanismo que reusará el cron de Fase 2
   * (D12), expuesto acá también para el botón del panel.
   */
  app.post<{ Params: { propertyAlias: string } }>(
    '/api/properties/:propertyAlias/ga4/mapping/revalidate',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      return revalidateGa4PropertyMapping(propertyAlias);
    }
  );

  /**
   * Health de una propiedad — Fase 3. `null` si todavía no tiene mapeo GA4
   * (mismo criterio que `GET .../ga4/mapping`: sin mapeo no es un error, es
   * "sin configurar todavía"). Reusa `buildPropertyHealthView` (`views.ts`),
   * el mismo módulo que en Fase 5 alimenta el chat de métricas (G4) — nunca
   * dos caminos para el mismo dato.
   */
  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/ga4/health', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    const mapping = await getGa4PropertyMapping(propertyAlias);
    if (!mapping) return null;
    return buildPropertyHealthView(mapping);
  });

  /**
   * Vista cross-propiedad (patrón `GET /api/catalog`, `catalog/routes.ts`) —
   * acotada a `listAccessibleProperties`, nunca a "todas las propiedades
   * mapeadas de cualquier organización". Solo devuelve una fila por
   * propiedad que SÍ tiene mapeo GA4 (las que no, no aparecen — el
   * dashboard las lista aparte como "sin configurar" a partir de
   * `listAccessibleProperties`, no de acá).
   */
  app.get('/api/ga4/health', async (request) => {
    const session = await requireSession(request);
    const accessible = (await listAccessibleProperties(session.userId, session.activeOrganizationId)).map(
      (p) => p.alias
    );
    const mappings = await listGa4PropertyMappingsForAliases(accessible);
    return buildGa4Overview(mappings);
  });

  /**
   * Serie de tendencia de UN evento (Fase 3) — bajo demanda, para el
   * gráfico del dashboard al abrir el detalle de un evento puntual.
   * `?hours=` opcional, tope 168 (7 días) para no forzar un rango arbitrario.
   */
  app.get<{ Params: { propertyAlias: string }; Querystring: { eventName?: string; hours?: string } }>(
    '/api/properties/:propertyAlias/ga4/health/trend',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const eventName = request.query.eventName;
      if (!eventName) throw new AppError('VALIDATION_ERROR', 'Falta "eventName"');
      const mapping = await getGa4PropertyMapping(propertyAlias);
      if (!mapping) return [];
      const hours = parseHours(request.query.hours);
      return buildEventTrendSeries(mapping, eventName, new Date(), hours);
    }
  );

  // ── Fase 6: métricas de negocio + segmentación ──────────────────────────

  /**
   * Métricas agregadas de una propiedad (users, sessions, revenue,
   * conversions) para un rango de fechas dado.
   */
  app.get<{ Params: { propertyAlias: string }; Querystring: { startDate?: string; endDate?: string } }>(
    '/api/properties/:propertyAlias/ga4/metrics',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const mapping = await getGa4PropertyMapping(propertyAlias);
      if (!mapping) throw new AppError('GA4_NOT_FOUND', 'Esta propiedad todavía no tiene una propiedad de GA4 conectada.');
      const startDate = request.query.startDate;
      const endDate = request.query.endDate;
      if (!startDate || !endDate) throw new AppError('VALIDATION_ERROR', 'Faltan "startDate" y "endDate"');
      return buildPropertyMetricsSummary(mapping, startDate, endDate);
    }
  );

  /**
   * Segmentación de un evento (device, platform) de una propiedad.
   * `hours` opcional (default 48, tope 168).
   */
  app.get<{ Params: { propertyAlias: string }; Querystring: { eventName?: string; hours?: string } }>(
    '/api/properties/:propertyAlias/ga4/segments',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const eventName = request.query.eventName;
      if (!eventName) throw new AppError('VALIDATION_ERROR', 'Falta "eventName"');
      const mapping = await getGa4PropertyMapping(propertyAlias);
      if (!mapping) throw new AppError('GA4_NOT_FOUND', 'Esta propiedad todavía no tiene una propiedad de GA4 conectada.');
      const hours = parseHours(request.query.hours) ?? 48;
      return buildEventSegmentation(mapping, eventName, hours);
    }
  );
}
