/**
 * Analytics a través de Stape . Solo lectura: toda llamada pasa por
 * la lista permitida de `stape/policy.ts`. El servidor responde con los nombres
 * en snake_case y aquí se devuelven con la forma de las APIs de Google, que es
 * la que usa el resto del monitoreo.
 *
 * No hay herramienta para listar los flujos de datos de una propiedad.
 */
import type { analyticsadmin_v1beta, analyticsdata_v1beta } from 'googleapis';
import { AppError } from '../lib/errors.js';
import { connections } from '../stape/connection.js';
import { callStape, type StapeCall } from '../stape/gateway.js';

export interface Ga4ReportRequest {
  propertyId: string;
  dateRanges: Array<{ startDate: string; endDate: string }>;
  dimensions: string[];
  metrics: string[];
  limit?: number;
  offset?: number;
}

export interface Ga4Api {
  listAccountSummaries(): Promise<analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaAccountSummary[]>;
  getProperty(propertyId: string): Promise<analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaProperty>;
  runReport(request: Ga4ReportRequest): Promise<analyticsdata_v1beta.Schema$RunReportResponse>;
  listCustomDimensions?(propertyId: string): Promise<Ga4CustomDimension[]>;
}

export interface Ga4CustomDimension {
  parameterName: string;
  displayName: string;
  scope: string;
}

type Row = Record<string, unknown>;

function camelKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Row).map(([key, item]) => [
      key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()),
      camelKeys(item),
    ])
  );
}

/** Algunas respuestas llegan envueltas en `result`. */
const unwrap = (value: unknown): unknown => (value as Row | null)?.result ?? value;

export function createStapeGa4Client(call: StapeCall = callStape): Ga4Api {
  const read = async (tool: string, args?: Row): Promise<unknown> =>
    camelKeys(unwrap(await call('agent', 'ga4', tool, args)));

  return {
    async listAccountSummaries() {
      const result = await read('get_account_summaries');
      const summaries = Array.isArray(result) ? result : (result as Row | null)?.accountSummaries;
      if (!Array.isArray(summaries)) {
        throw new AppError(
          'GA4_API_ERROR',
          'Stape devolvió una lista de GA4 que no se pudo leer. Inténtalo nuevamente.'
        );
      }
      return summaries as analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaAccountSummary[];
    },

    async getProperty(propertyId) {
      return (await read('get_property_details', {
        property_id: propertyId,
      })) as analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaProperty;
    },

    async listCustomDimensions(propertyId) {
      const result = (await read('get_custom_dimensions_and_metrics', { property_id: propertyId })) as Row | null;
      const dimensions = result?.customDimensions;
      if (!Array.isArray(dimensions))
        throw new AppError('GA4_API_ERROR', 'Stape devolvió las dimensiones de GA4 en un formato que no se pudo leer.');
      const text = (value: unknown) =>
        typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
      return (dimensions as Row[]).flatMap((item) =>
        text(item.parameterName)
          ? [{ parameterName: text(item.parameterName), displayName: text(item.displayName), scope: text(item.scope) }]
          : []
      );
    },

    async runReport(request) {
      const report = (await read('run_report', {
        property_id: request.propertyId,
        date_ranges: request.dateRanges.map((range) => ({ start_date: range.startDate, end_date: range.endDate })),
        dimensions: request.dimensions,
        metrics: request.metrics,
        return_property_quota: true,
        ...(request.limit ? { limit: request.limit } : {}),
        ...(request.offset ? { offset: request.offset } : {}),
      })) as analyticsdata_v1beta.Schema$RunReportResponse;
      // Sin ninguna señal de reporte, tratarlo como vacío inventaría una caída.
      if (!report || (!report.metricHeaders && !report.dimensionHeaders && !report.rows)) {
        throw new AppError(
          'GA4_API_ERROR',
          'Stape devolvió un reporte de GA4 que no se pudo leer. Inténtalo nuevamente.'
        );
      }
      return report;
    },
  };
}

/** Los datos de GA4 se cruzan con los de GTM: solo se leen si los dos usan la misma cuenta de Google. */
export const stapeGa4Client = createStapeGa4Client(async (path, server, tool, args) => {
  await connections.requireSameAccount();
  return callStape(path, server, tool, args);
});
