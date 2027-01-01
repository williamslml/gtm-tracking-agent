import { saveSiteAudit, SITE_AUDIT_STATUSES } from '../../audit/site-report.js';
import { z } from 'zod';
import { exportAudit } from '../../audit/export.js';
import { auditProperty } from '../../audit/service.js';
import { readLiveVersion } from '../../catalog/published.js';
import { readPropertyCatalog } from '../../catalog/query.js';
import { eventTrend, monitorProperty, propertyTotals, type MonitorPeriod } from '../../ga4/monitor.js';
import { ga4LinkOf, linkGa4, linkOtherGa4, readEventBreakdown, requireGa4Link, unlinkGa4 } from '../../ga4/report.js';
import { changeWatchlist, readWatchlist } from '../../ga4/watchlist.js';
import { addDays } from '../../ga4/time.js';
import { getProperty, listProperties } from '../../gtm/client.js';
import { AppError } from '../../lib/errors.js';
import { aliasParam, pageParams, paginate, type Registrar, type ToolContext } from '../tool.js';

const eventParam = z.string().trim().min(1).max(100);
const daysParam = z
  .union([z.literal(7), z.literal(14), z.literal(28)])
  .describe('Días del período: 7 (por defecto), 14 o 28.');

const NOTHING_WATCHED =
  'No hay eventos elegidos en monitoring.md. La persona elige cuáles vigilar y se agregan con gtm_set_monitored_events.';

/** Resumen de todas las propiedades. Lo que no se pudo revisar se dice, no se omite. */
async function monitorAll(days: MonitorPeriod | undefined, { operation }: ToolContext) {
  const properties = await listProperties();
  const reviewed = [];
  const notReviewed: Array<{ propertyAlias: string; reason: string }> = [];
  for (const [index, property] of properties.entries()) {
    operation.signal?.throwIfAborted();
    operation.progress?.(index, properties.length, `Revisando ${property.alias}`);
    const link = ga4LinkOf(property);
    if (!link) {
      notReviewed.push({ propertyAlias: property.alias, reason: 'No tiene GA4 vinculado.' });
      continue;
    }
    try {
      const only = readWatchlist(property).map((event) => event.eventName);
      if (only.length === 0) {
        notReviewed.push({ propertyAlias: property.alias, reason: NOTHING_WATCHED });
        continue;
      }
      const { rows } = await readPropertyCatalog(property);
      const { events, ...report } = await monitorProperty(link, rows, { days, only });
      const attention = events.filter(
        (event) =>
          event.health === 'failed' ||
          event.health === 'degraded' ||
          event.count === 0 ||
          event.earlySignal !== null ||
          event.anomalousRise
      );
      reviewed.push({
        ...report,
        notInGa4: report.notInGa4.length,
        totalEvents: events.length,
        needAttention: attention.length + report.notPublished.length + report.paused.length,
        attention: attention.slice(0, 10),
      });
    } catch (error) {
      operation.signal?.throwIfAborted();
      notReviewed.push({
        propertyAlias: property.alias,
        reason: error instanceof AppError ? error.message : 'Ocurrió un error inesperado.',
      });
    }
  }
  return { reviewed: reviewed.sort((a, b) => b.needAttention - a.needAttention), notReviewed };
}

async function publishedMeasurementIds({ alias }: { alias: string }): Promise<string[]> {
  const live = await readLiveVersion(alias).catch(() => null);
  return [...new Set(JSON.stringify([live?.tag, live?.variable]).match(/\bG-[A-Z0-9]{4,15}\b/g) ?? [])].sort();
}

export function registerMonitoringTools(tool: Registrar): void {
  tool('gtm_audit_container', {
    title: 'Auditar un contenedor',
    description:
      'Audita lo publicado y, aparte, los cambios del workspace: duplicados, referencias rotas, SDK, HTML personalizado, datos personales, consentimiento, nombres, elementos sin uso y eventos que no llegan. scope monitored muestra solo lo que afecta a los eventos elegidos en monitoring.md; all, todo el contenedor. No modifica nada. notReviewed dice lo que no se pudo revisar: nunca lo presentes como correcto. checkSite false omite la visita al sitio. saveReport guarda además el informe en .md.',
    input: {
      propertyAlias: aliasParam,
      scope: z.enum(['monitored', 'all']),
      checkSite: z.boolean().optional(),
      saveReport: z.boolean().optional(),
      ...pageParams,
    },
    // Con saveReport escribe el informe en la carpeta de notas.
    access: 'local',
    run: async ({ propertyAlias, scope, checkSite, saveReport, ...page }, { operation }) => {
      const report = await auditProperty(propertyAlias, { scope, checkSite }, operation);
      return {
        ...report,
        published: report.published && { ...report.published, findings: paginate(report.published.findings, page) },
        workspace: report.workspace && {
          ...report.workspace,
          newFindings: paginate(report.workspace.newFindings, page),
        },
        file: saveReport ? await exportAudit(report) : null,
      };
    },
  });

  tool('gtm_save_site_audit', {
    title: 'Guardar la auditoría del sitio',
    description:
      'Guarda el informe de la auditoría del sitio en .md en los informes del cliente: resumen, cobertura, una fila por ruta y evento y un solo paso siguiente. No cambia GTM ni el catálogo.',
    input: {
      propertyAlias: aliasParam,
      summary: z.string().trim().min(1).max(2000),
      coverage: z.array(z.string().trim().min(1).max(300)).min(1).max(60),
      rows: z
        .array(
          z.strictObject({
            route: z.string().trim().min(1).max(300),
            action: z.string().trim().min(1).max(200),
            when: z.string().trim().max(300),
            platform: z.string().trim().max(100),
            parameters: z.string().trim().max(500),
            status: z.enum(SITE_AUDIT_STATUSES),
            severity: z.enum(['alta', 'media', 'baja']).optional(),
            fix: z.string().trim().max(500).optional(),
          })
        )
        .max(500),
      nextStep: z.string().trim().min(1).max(500),
    },
    access: 'local',
    run: (input) => saveSiteAudit(input),
  });

  tool('gtm_link_ga4', {
    title: 'Vincular GA4',
    description:
      'Vincula una propiedad con su propiedad de GA4 para comparar lo publicado con lo que llega. Elige ga4PropertyId de gtm_list_accounts. Devuelve los ID de medición que usa el contenedor publicado, para confirmar que coincidan. Con additional suma otra GA4 a la que ese contenedor también envía: solo la usa el análisis del cliente, y la principal sigue siendo la que se vigila.',
    input: {
      propertyAlias: aliasParam,
      ga4PropertyId: z.string().regex(/^\d{5,15}$/, 'Usa el número de la propiedad de GA4.'),
      measurementId: z
        .string()
        .regex(/^G-[A-Z0-9]{4,15}$/, 'El ID de medición tiene la forma G-XXXXXXXXXX.')
        .optional(),
      additional: z.boolean().optional(),
    },
    access: 'local',
    idempotent: true,
    run: async ({ propertyAlias, ga4PropertyId, measurementId, additional }) => {
      const property = await (additional ? linkOtherGa4 : linkGa4)(propertyAlias, ga4PropertyId, measurementId ?? null);
      const published = await publishedMeasurementIds(property);
      const warnings =
        measurementId && published.length > 0 && !published.includes(measurementId)
          ? [
              `El contenedor publicado envía a ${published.join(', ')}, no a ${measurementId}. Confirma con la persona que sea la propiedad de GA4 correcta.`,
            ]
          : [];
      return {
        propertyAlias,
        ga4PropertyId: property.ga4PropertyId,
        measurementId: property.measurementId,
        timezone: property.timezone,
        otherGa4: property.otherGa4,
        publishedMeasurementIds: published,
        warnings,
      };
    },
  });

  tool('gtm_unlink_ga4', {
    title: 'Desvincular GA4',
    description:
      'Quita el vínculo con GA4 en el plugin. Sin ga4PropertyId quita todos; con uno, solo ese. En Google no cambia nada.',
    input: {
      propertyAlias: aliasParam,
      ga4PropertyId: z
        .string()
        .regex(/^\d{5,15}$/)
        .optional(),
    },
    access: 'local',
    destructive: true,
    idempotent: true,
    run: async ({ propertyAlias, ga4PropertyId }) => {
      await unlinkGa4(propertyAlias, ga4PropertyId);
      return { unlinked: propertyAlias };
    },
  });

  tool('gtm_set_monitored_events', {
    title: 'Elegir qué vigilar',
    description:
      'Agrega o quita eventos de monitoring.md, la lista que revisa gtm_monitor_events, y la devuelve completa. Sin cambios, solo la muestra. Los elige la persona: no agregues todo el catálogo por tu cuenta. notInGa4 son los que GA4 no puede confirmar.',
    input: {
      propertyAlias: aliasParam,
      add: z
        .array(
          z.strictObject({
            eventName: eventParam,
            reason: z.string().trim().min(1).max(300).optional().describe('Por qué importa.'),
          })
        )
        .max(50)
        .default([]),
      remove: z.array(eventParam).max(50).default([]),
    },
    access: 'local',
    destructive: true,
    idempotent: true,
    run: async ({ propertyAlias, add, remove }) => {
      const property = await getProperty(propertyAlias);
      if (add.length === 0 && remove.length === 0)
        return { propertyAlias, events: readWatchlist(property), notInGa4: [] };
      const { rows } = add.length > 0 ? await readPropertyCatalog(property) : { rows: [] };
      const missing = add
        .filter(({ eventName }) => !rows.some((row) => row.eventName === eventName))
        .map(({ eventName }) => `«${eventName}»`);
      if (missing.length > 0)
        throw new AppError(
          'VALIDATION_ERROR',
          `No están publicados: ${missing.join(', ')}. Revisa los nombres en el catálogo.`
        );
      return {
        propertyAlias,
        events: changeWatchlist(property, add, remove),
        notInGa4: add
          .map(({ eventName }) => eventName)
          .filter((name) => !rows.some((row) => row.eventName === name && row.expectedInGa4)),
      };
    },
  });

  tool('gtm_monitor_events', {
    title: 'Revisar los datos',
    description:
      'Compara en GA4 los eventos elegidos en monitoring.md con el período anterior y dice cuáles van bien, bajaron, cayeron o nunca llegaron, ordenados por urgencia. No revisa el resto del catálogo. notPublished son los elegidos que ya no están publicados y paused, los que están en pausa. health es la salud (ok, degraded, failed o no_data). Incluye usuarios, sesiones, ingresos y eventos clave. Sin propertyAlias resume todas las propiedades. dataUntil es el último día que GA4 terminó de procesar: un día sin terminar no es una caída.',
    input: { propertyAlias: aliasParam.optional(), days: daysParam.optional() },
    access: 'read',
    run: async ({ propertyAlias, days }, context) => {
      if (!propertyAlias) return monitorAll(days, context);
      const link = await requireGa4Link(propertyAlias);
      const property = await getProperty(propertyAlias);
      const only = readWatchlist(property).map((event) => event.eventName);
      if (only.length === 0) throw new AppError('VALIDATION_ERROR', NOTHING_WATCHED);
      const { rows } = await readPropertyCatalog(property);
      const report = await monitorProperty(link, rows, { days, only });
      return { ...report, totals: await propertyTotals(report, link) };
    },
  });

  tool('gtm_get_event_trend', {
    title: 'Ver la tendencia',
    description: 'Muestra un evento día por día en GA4, frente al período anterior, y por dispositivo y plataforma.',
    input: { propertyAlias: aliasParam, eventName: eventParam, days: daysParam.optional() },
    access: 'read',
    run: async ({ propertyAlias, eventName, days }) => {
      const link = await requireGa4Link(propertyAlias);
      const trend = await eventTrend(link, eventName, { days });
      return {
        ...trend,
        ...(await readEventBreakdown(link, eventName, addDays(trend.dataUntil, -(days ?? 7) + 1), trend.dataUntil)),
      };
    },
  });
}
