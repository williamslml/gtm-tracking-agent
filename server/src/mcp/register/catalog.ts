import { z } from 'zod';
import { getProperty } from '../../gtm/client.js';
import { defaultVocabulary, deleteKnowledgeEvent, deleteKnowledgeParameter, listKnowledge, saveKnowledgeEvent, saveKnowledgeParameter } from '../../gtm/knowledge.js';
import { saveDescription } from '../../catalog/descriptions.js';
import { gtm_export_catalog, saveCatalog } from '../../catalog/export.js';
import { IMPLEMENTATION_STATUSES, saveImplementationReport, type ImplementationRow } from '../../catalog/implementation.js';
import { queryFilteredCatalog, readPropertyCatalog, type CatalogRow } from '../../catalog/query.js';
import { startCorrection, validateCatalogEvents } from '../../catalog/validation/service.js';
import { MAX_EVENTS_PER_CORRECTION } from '../../catalog/validation/correction.js';
import { resolveEventStatus } from '../../catalog/validation/status.js';
import { AppError } from '../../lib/errors.js';
import { propertyState } from '../../store/state.js';
import { aliasParam, idParam, pageParams, paginate, type Registrar } from '../tool.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD.');
const filtersParam = z.object({
  propertyAlias: aliasParam.optional(),
  status: z.enum(['active', 'removed']).optional().describe("'active' es lo publicado; 'removed' es lo que estuvo y ya no."),
  sinceDate: day.optional(),
  untilDate: day.optional(),
  search: z.string().max(100).optional(),
  missingDescription: z.boolean().optional().describe('Solo eventos con algún parámetro sin describir.'),
});
const nameParam = z.string().trim().min(1).max(100);
const textParam = z.string().trim().max(200);
const implementationRow = z.object({
  row: nameParam.describe('Cómo se ubica en el archivo: número de fila, hoja, página o título.'),
  event: nameParam,
  status: z.enum(Object.keys(IMPLEMENTATION_STATUSES) as [ImplementationRow['status'], ...ImplementationRow['status'][]]),
  detail: z.string().trim().max(500).optional().describe('Qué se mide, dónde, con qué datos y a qué plataformas.'),
  tested: z.boolean().optional(),
  note: z.string().trim().max(300).optional().describe('El motivo, el dato que falta o lo que se cambió respecto del archivo.'),
});

function withStatus(row: CatalogRow) {
  const state = propertyState(row.propertyAlias);
  const validation = state.validations[row.tagId];
  const correction = state.corrections[row.tagId];
  if (row.status === 'removed') return { ...row, statusText: 'ya no está publicado', validation: null };
  // Sin ninguna comprobación no se afirma que funcione.
  const checked = validation?.configFingerprint === row.configFingerprint || correction !== undefined;
  const { status, possibleFalseAlarm } = resolveEventStatus({ configFingerprint: row.configFingerprint, validation, correction });
  return {
    ...row,
    statusText: checked ? status : 'sin comprobar',
    possibleFalseAlarm,
    validation: validation ? { outcome: validation.outcome, reason: validation.reason, validatedAt: validation.validatedAt } : null,
  };
}

export function registerCatalogTools(tool: Registrar): void {
  tool('gtm_query_catalog', {
    title: 'Consultar el catálogo',
    description:
      'Lista los eventos publicados, leídos ahora de GTM: tag, trigger, condición, parámetros y estado de la última comprobación en el sitio. Para saber si los datos llegan a GA4 usa gtm_monitor_events.',
    input: { filters: filtersParam, ...pageParams },
    access: 'read',
    run: async ({ filters, ...page }) => paginate((await queryFilteredCatalog(filters)).map(withStatus), page),
  });

  tool('gtm_export_catalog', {
    title: 'Exportar el catálogo',
    description: 'Guarda en un informe .md los eventos que cumplen un filtro, en la carpeta del cliente, y devuelve las rutas en files. Sin propertyAlias, un informe por cliente. Para el listado completo usa gtm_save_catalog.',
    input: { filters: filtersParam },
    access: 'local',
    run: ({ filters }) => gtm_export_catalog(filters),
  });

  tool('gtm_save_catalog', {
    title: 'Actualizar el catálogo',
    description:
      'Deja al día catalog.md, con todos los eventos publicados de un cliente: qué miden, plataforma, tag, cuándo se activan, datos y estado. Con propertyAlias actualiza el cliente de esa propiedad; sin él, todos. notUpdated son las propiedades que no se pudieron leer: su tabla sigue con los datos anteriores.',
    input: { propertyAlias: aliasParam.optional() },
    access: 'local',
    idempotent: true,
    run: ({ propertyAlias }) => saveCatalog(propertyAlias),
  });

  tool('gtm_save_implementation_report', {
    title: 'Guardar el resumen de una implementación',
    description:
      'Guarda en la carpeta del cliente un informe .md con el resultado de cada fila de un archivo de implementación, para el equipo, y devuelve su ruta. Una llamada por propiedad. No escribe en GTM ni lee el archivo. source es solo el nombre del archivo. No mandes datos personales ni secretos.',
    input: { propertyAlias: aliasParam, source: nameParam, rows: z.array(implementationRow).min(1).max(200) },
    access: 'local',
    run: ({ propertyAlias, source, rows }) => saveImplementationReport(propertyAlias, source, rows),
  });

  tool('gtm_update_catalog_description', {
    title: 'Describir un parámetro',
    description: 'Guarda qué significa un parámetro en un evento publicado.',
    input: { propertyAlias: aliasParam, eventName: nameParam, parameterName: nameParam, description: textParam },
    access: 'local',
    idempotent: true,
    run: async ({ propertyAlias, eventName, parameterName, description }) => {
      const property = await getProperty(propertyAlias);
      const { rows } = await readPropertyCatalog(property);
      if (!rows.some((row) => row.eventName === eventName && row.parameters.some((parameter) => parameter.name === parameterName))) {
        throw new AppError('VALIDATION_ERROR', `Ningún evento «${eventName}» publicado tiene el parámetro «${parameterName}». Revisa el catálogo.`);
      }
      saveDescription(property.client, propertyAlias, eventName, parameterName, description);
      return { propertyAlias, eventName, parameterName, description };
    },
  });

  tool('gtm_validate_catalog_events', {
    title: 'Volver a validar',
    description:
      'Prueba en el sitio los eventos que ya están publicados y guarda el resultado. No envía nada a las plataformas. Sin tagIds prueba los que tienen una prueba guardada; withoutTest son los que no se pudieron comprobar. Puede tardar varios minutos.',
    input: { propertyAlias: aliasParam, tagIds: z.array(idParam).min(1).max(50).optional() },
    access: 'local',
    run: ({ propertyAlias, tagIds }, { operation }) => validateCatalogEvents(propertyAlias, tagIds, operation),
  });

  tool('gtm_start_correction', {
    title: 'Corregir eventos',
    description: 'Marca eventos publicados como en corrección y devuelve su configuración, su prueba y el último resultado, para saber qué cambiar. No cambia nada en GTM.',
    input: { propertyAlias: aliasParam, tagIds: z.array(idParam).min(1).max(MAX_EVENTS_PER_CORRECTION) },
    access: 'local',
    run: ({ propertyAlias, tagIds }) => startCorrection(propertyAlias, tagIds),
  });

  tool('gtm_get_knowledge', {
    title: 'Consultar Knowledge',
    description:
      'Devuelve el vocabulario propio de eventos y parámetros (events, parameters) y, en defaults, la convención del plugin para lo que no tiene nombre propio. Consúltalo antes de nombrar algo nuevo: gana lo propio y, si no hay, se usa defaults.',
    input: { search: z.string().max(100).optional() },
    access: 'read',
    run: async ({ search }) => {
      const { events, parameters } = await listKnowledge();
      const wanted = search?.toLowerCase();
      const match = (item: { name: string; description: string }) => !wanted || `${item.name} ${item.description}`.toLowerCase().includes(wanted);
      const fallback = defaultVocabulary();
      const missing = <T extends { name: string; description: string }>(items: T[], own: T[]) => items.filter((item) => match(item) && !own.some((other) => other.name.toLowerCase() === item.name.toLowerCase()));
      return {
        events: events.filter(match),
        parameters: parameters.filter(match),
        defaults: { events: missing(fallback.events, events), parameters: missing(fallback.parameters, parameters) },
      };
    },
  });

  tool('gtm_save_knowledge_event', {
    title: 'Guardar un evento en Knowledge',
    description: 'Agrega un evento a Knowledge o cambia el que ya existe. Los de ecommerce son fijos. Los tags de GTM no cambian.',
    input: {
      name: nameParam,
      newName: nameParam.optional(),
      description: textParam.optional(),
      parameters: z.array(z.object({ name: nameParam, isOptional: z.boolean().optional() })).max(50).optional(),
    },
    access: 'local',
    idempotent: true,
    run: saveKnowledgeEvent,
  });

  tool('gtm_delete_knowledge_event', {
    title: 'Quitar un evento de Knowledge',
    description: 'Quita un evento propio de Knowledge. Si la convención por defecto tiene uno con ese nombre, vuelve a valer ese. Los tags de GTM no cambian.',
    input: { name: nameParam },
    access: 'local',
    destructive: true,
    run: async ({ name }) => {
      await deleteKnowledgeEvent(name);
      return { deleted: name };
    },
  });

  tool('gtm_save_knowledge_parameter', {
    title: 'Guardar un parámetro en Knowledge',
    description: 'Agrega un parámetro a Knowledge o cambia el que ya existe. Un nombre nuevo se actualiza también en sus eventos.',
    input: {
      name: nameParam,
      newName: nameParam.optional(),
      description: textParam.optional(),
      type: z.enum(['text', 'number', 'currency', 'date', 'product_list']).nullable().optional(),
    },
    access: 'local',
    idempotent: true,
    run: saveKnowledgeParameter,
  });

  tool('gtm_delete_knowledge_parameter', {
    title: 'Quitar un parámetro de Knowledge',
    description: 'Quita un parámetro de Knowledge y de los eventos que lo usan allí. Los tags de GTM no cambian.',
    input: { name: nameParam },
    access: 'local',
    destructive: true,
    run: async ({ name }) => {
      await deleteKnowledgeParameter(name);
      return { deleted: name };
    },
  });
}
