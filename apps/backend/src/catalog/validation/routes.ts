/**
 * Rutas de la validación en vivo del Catálogo. Ver API.md, sección
 * «Validación en vivo del Catálogo».
 *
 * Permisos por propiedad (`lib/authorize.ts`): `viewer`+ para leer, `editor`+
 * para validar, cambiar la frecuencia y abrir una corrección. Ninguna ruta
 * llama a GTM ni publica: «Corregir» solo marca el evento como «Pendiente» y
 * devuelve el mensaje para el chat.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listAccessibleProperties } from '../../access/property-access.js';
import { authorize } from '../../lib/authorize.js';
import { AppError } from '../../lib/errors.js';
import { requireSession } from '../../lib/session-auth.js';
import { attachHealth } from './health.js';
import { buildCorrectionMessage, loadCorrectionSpec, MAX_EVENTS_PER_CORRECTION } from './correction.js';
import { FREQUENCY_OPTIONS_HOURS, isFrequencyHours } from './schedule.js';
import { requestValidations } from './service.js';
import {
  clearCorrection,
  getCatalogEvent,
  getPropertyFrequency,
  listActiveCatalogEvents,
  listResults,
  setEventFrequency,
  setPropertyFrequency,
  startCorrection,
} from './store.js';

/** Validar de una vez más de esto satura la cola sin aportar: se piden por tandas. */
const MAX_EVENTS_PER_REQUEST = 100;

const frequencySchema = z
  .number({ invalid_type_error: 'Elige cada cuántas horas validar.' })
  .refine(isFrequencyHours, `La frecuencia debe ser de ${FREQUENCY_OPTIONS_HOURS.join(', ')} horas.`);

const idsSchema = z
  .array(z.string().min(1).max(100))
  .min(1, 'Elige al menos un evento.')
  .max(MAX_EVENTS_PER_REQUEST, `Puedes validar hasta ${MAX_EVENTS_PER_REQUEST} eventos a la vez.`);

const validateBodySchema = z.object({ ids: idsSchema });
const correctionBodySchema = z.object({
  ids: z
    .array(z.string().min(1).max(100))
    .min(1, 'Elige al menos un evento.')
    .max(MAX_EVENTS_PER_CORRECTION, `Puedes corregir hasta ${MAX_EVENTS_PER_CORRECTION} eventos en un mismo chat.`),
});
const propertyFrequencyBodySchema = z.object({ frequencyHours: frequencySchema });
const eventFrequencyBodySchema = z.object({ frequencyHours: frequencySchema.nullable() });

async function requireActiveEvent(propertyAlias: string, id: string) {
  const event = await getCatalogEvent(id);
  // Un id de otra propiedad se responde igual que uno inexistente: no revela nada.
  if (!event || event.propertyAlias !== propertyAlias) {
    throw new AppError('GTM_NOT_FOUND', 'No se encontró ese evento en el catálogo de esta propiedad.');
  }
  if (event.status !== 'active') {
    throw new AppError('VALIDATION_ERROR', 'Este evento ya no está publicado, así que no se puede validar ni corregir.');
  }
  return event;
}

export function registerCatalogValidationRoutes(app: FastifyInstance): void {
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/catalog/validations',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'editor');
      const { ids } = validateBodySchema.parse(request.body);
      const events = await listActiveCatalogEvents(propertyAlias, [...new Set(ids)]);
      if (events.length === 0) {
        throw new AppError('VALIDATION_ERROR', 'Ninguno de esos eventos está publicado en esta propiedad.');
      }
      const result = await requestValidations(events, 'manual', session.userId);
      return { ...result, skipped: new Set(ids).size - events.length };
    }
  );

  app.get<{ Params: { propertyAlias: string; id: string } }>(
    '/api/properties/:propertyAlias/catalog/:id/validations',
    async (request) => {
      const { propertyAlias, id } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const event = await getCatalogEvent(id);
      if (!event || event.propertyAlias !== propertyAlias) {
        throw new AppError('GTM_NOT_FOUND', 'No se encontró ese evento en el catálogo de esta propiedad.');
      }
      return listResults(id, 20);
    }
  );

  app.put<{ Params: { propertyAlias: string; id: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/catalog/:id/validation-frequency',
    async (request) => {
      const { propertyAlias, id } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const { frequencyHours } = eventFrequencyBodySchema.parse(request.body);
      await requireActiveEvent(propertyAlias, id);
      await setEventFrequency(id, propertyAlias, frequencyHours);
      return { frequencyHours };
    }
  );

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/validation-settings', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return { frequencyHours: await getPropertyFrequency(propertyAlias), options: FREQUENCY_OPTIONS_HOURS };
  });

  app.put<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/validation-settings',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'editor');
      const { frequencyHours } = propertyFrequencyBodySchema.parse(request.body);
      await setPropertyFrequency(propertyAlias, frequencyHours, session.userId);
      return { frequencyHours, options: FREQUENCY_OPTIONS_HOURS };
    }
  );

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/catalog/corrections',
    async (request) => {
      const { propertyAlias } = request.params;
      const session = await authorize(request, propertyAlias, 'editor');
      const ids = [...new Set(correctionBodySchema.parse(request.body).ids)];
      const events = await listActiveCatalogEvents(propertyAlias, ids);
      if (events.length !== ids.length) {
        throw new AppError('VALIDATION_ERROR', 'Algunos eventos ya no están publicados en esta propiedad. Actualiza la lista e inténtalo nuevamente.');
      }
      const contexts = await Promise.all(
        events.map(async (event) => ({
          event,
          lastResult: (await listResults(event.id, 1))[0] ?? null,
          spec: await loadCorrectionSpec(event),
        }))
      );
      await startCorrection(events, session.userId, new Date());
      return { propertyAlias, ids: events.map((event) => event.id), message: buildCorrectionMessage(contexts) };
    }
  );

  app.delete<{ Params: { propertyAlias: string; id: string } }>(
    '/api/properties/:propertyAlias/catalog/:id/correction',
    async (request, reply) => {
      const { propertyAlias, id } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const event = await getCatalogEvent(id);
      if (!event || event.propertyAlias !== propertyAlias) {
        throw new AppError('GTM_NOT_FOUND', 'No se encontró ese evento en el catálogo de esta propiedad.');
      }
      await clearCorrection(id);
      return reply.status(204).send();
    }
  );

  /**
   * Aviso dentro de la app: cuántos eventos están «Fallido» en las propiedades
   * a las que la sesión tiene acceso (contador del menú y aviso del Catálogo).
   */
  app.get('/api/catalog/health-summary', async (request) => {
    const session = await requireSession(request);
    const accessible = (await listAccessibleProperties(session.userId, session.activeOrganizationId)).map((p) => p.alias);
    const rows = (await Promise.all(accessible.map((alias) => listActiveCatalogEvents(alias)))).flat();
    const withHealth = await attachHealth(rows);
    const count = (status: string) => withHealth.filter((row) => row.health?.status === status).length;
    return {
      failed: count('fallido'),
      degraded: count('degradado'),
      pending: count('pendiente'),
      failedEvents: withHealth
        .filter((row) => row.health?.status === 'fallido')
        .slice(0, 20)
        .map((row) => ({ id: row.id, propertyAlias: row.propertyAlias, eventName: row.eventName, reason: row.health?.reason ?? null })),
    };
  });
}
