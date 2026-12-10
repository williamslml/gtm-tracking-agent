/**
 * Wrapper autenticado sobre googleapis (GA4 Admin API v1beta + Data API
 * v1beta) — Monitoreo GA4 (Fase 7). Mismo patrón
 * de construcción que `gtm/client.ts` (singleton + `google.auth.GoogleAuth`),
 * pero credencial y scope SEPARADOS (G1 del plan): nunca se reusa la Service
 * Account del agente de GTM (`GOOGLE_SERVICE_ACCOUNT_JSON`, scope
 * `tagmanager.*`) para leer GA4 — esta es una SA propia, solo lectura.
 */
import { google, analyticsadmin_v1beta, analyticsdata_v1beta } from 'googleapis';
import { AppError, extractGoogleErrorMessage } from '../lib/errors.js';
import { googleApiRetryOptions } from '../lib/google-api-retry.js';
import { childLogger } from '../lib/logger.js';
import { usesStape } from '../stape/desktop-user.js';
import { stapeGa4Client } from './stape-client.js';

const log = childLogger('ga4.client');

/** Única credencial y único scope que este módulo pide — nunca `analytics.edit`, el Monitoreo es exclusivamente de lectura (ver ancla del plan: "el chat de métricas es solo lectura", extendido acá a todo el módulo). */
export const GA4_SCOPES = ['https://www.googleapis.com/auth/analytics.readonly'] as const;

function resolveGa4Credentials(): Record<string, unknown> {
  const raw = process.env.GOOGLE_GA4_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    throw new AppError('CONFIG_ERROR', 'GOOGLE_GA4_SERVICE_ACCOUNT_JSON no está configurada (ver ENVIRONMENT.md)');
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new AppError('CONFIG_ERROR', 'GOOGLE_GA4_SERVICE_ACCOUNT_JSON no es un JSON válido', { cause: error });
  }
}

/**
 * Clasifica un error de la GA4 Admin/Data API (googleapis) según su status
 * HTTP — mismo criterio que `wrapGtmError` (gtm/client.ts), códigos propios
 * (nunca reusar `GTM_*`: son APIs de Google distintas). El 403 acá NO
 * siempre es un error fatal de la llamada — el cross-check (ancla 8) lo
 * captura explícitamente para marcar `state='warning'` en vez de propagarlo,
 * ver `property-mapping.ts`.
 */
export function wrapGa4Error(error: unknown, context: string): AppError {
  const status = (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status;
  const detail = extractGoogleErrorMessage(error);

  if (status === 429) {
    return new AppError('GA4_QUOTA_EXCEEDED', `${context}: cuota de la API de GA4 excedida`, {
      retryable: true,
      cause: error,
    });
  }
  if (status === 404) {
    return new AppError('GA4_NOT_FOUND', `${context}: recurso no encontrado en GA4`, { retryable: false, cause: error });
  }
  if (status === 403) {
    return new AppError(
      'GA4_PERMISSION_DENIED',
      `${context}: la Service Account de GA4 no tiene acceso a este recurso`,
      { retryable: false, cause: error }
    );
  }
  return new AppError('GA4_API_ERROR', `${context}: ${detail ?? 'error de la API de GA4'}`, {
    retryable: false,
    cause: error,
  });
}

export class Ga4Client {
  readonly supportsDataStreams: boolean = true;

  constructor(
    private readonly admin: analyticsadmin_v1beta.Analyticsadmin,
    // Todavía sin uso en Fase 1 (discovery/mapeo) — la recolección horaria
    // (Fase 2, runReport) es quien lo va a necesitar; se construye acá desde
    // ya para que el singleton de abajo sea el único punto de auth de GA4.
    private readonly data: analyticsdata_v1beta.Analyticsdata
  ) {}

  /** `accountSummaries.list` — cuentas y propiedades visibles para la SA, con `displayName` (para que el frontend arme un selector). Pagina hasta agotar `nextPageToken` (el default de la API es 50 resultados por página). */
  async listAccountSummaries(): Promise<analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaAccountSummary[]> {
    try {
      const summaries: analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaAccountSummary[] = [];
      let pageToken: string | undefined;
      do {
        const { data } = await this.admin.accountSummaries.list({ pageToken, pageSize: 200 });
        summaries.push(...(data.accountSummaries ?? []));
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);
      return summaries;
    } catch (error) {
      throw wrapGa4Error(error, 'listAccountSummaries');
    }
  }

  /** `properties.get` — trae `timeZone` (reporting time zone) y `serviceLevel`, que NO vienen en `accountSummaries.list` (ver 9.1 del plan). `propertyId` sin el prefijo `properties/`. */
  async getProperty(propertyId: string): Promise<analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaProperty> {
    try {
      const { data } = await this.admin.properties.get({ name: `properties/${propertyId}` });
      return data;
    } catch (error) {
      throw wrapGa4Error(error, `getProperty(${propertyId})`);
    }
  }

  /** `properties.dataStreams.list` — solo admite `pageSize`/`pageToken`, sin filtro server-side por `type` (ver 9.1 del plan); filtrar `WEB_DATA_STREAM` client-side con `findWebMeasurementId`. */
  async listDataStreams(propertyId: string): Promise<analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaDataStream[]> {
    try {
      const streams: analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaDataStream[] = [];
      let pageToken: string | undefined;
      do {
        const { data } = await this.admin.properties.dataStreams.list({
          parent: `properties/${propertyId}`,
          pageToken,
          pageSize: 200,
        });
        streams.push(...(data.dataStreams ?? []));
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);
      return streams;
    } catch (error) {
      throw wrapGa4Error(error, `listDataStreams(${propertyId})`);
    }
  }

  /**
   * `runReport` (Data API v1beta) — Fase 2 (ver ga4/collector.ts). Siempre se
   * pide con `returnPropertyQuota: true` (D2): el `propertyQuota` de la
   * respuesta es la única forma de conocer el consumo sin gastar una llamada
   * aparte (no existe, en el cliente tipado de `googleapis`, un endpoint de
   * "solo cuota" — ver D8/9.1 del plan). `keepEmptyRows` se expone explícito
   * porque GA4 omite filas en 0 por defecto (el collector rellena ceros él
   * mismo del lado del evaluador, nunca confía en que la API los devuelva).
   */
  async runReport(request: {
    propertyId: string;
    dateRanges: { startDate: string; endDate: string }[];
    dimensions: string[];
    metrics: string[];
    keepEmptyRows?: boolean;
    /** Paginación: la API devuelve 10.000 filas por defecto. */
    limit?: number;
    offset?: number;
  }): Promise<{
    report: analyticsdata_v1beta.Schema$RunReportResponse;
    propertyQuota?: analyticsdata_v1beta.Schema$PropertyQuota;
  }> {
    try {
      const { data } = await this.data.properties.runReport({
        property: `properties/${request.propertyId}`,
        requestBody: {
          dateRanges: request.dateRanges,
          dimensions: request.dimensions.map((name) => ({ name })),
          metrics: request.metrics.map((name) => ({ name })),
          keepEmptyRows: request.keepEmptyRows ?? true,
          returnPropertyQuota: true,
          ...(request.limit ? { limit: String(request.limit) } : {}),
          ...(request.offset ? { offset: String(request.offset) } : {}),
        },
      });
      return { report: data, propertyQuota: data.propertyQuota ?? undefined };
    } catch (error) {
      throw wrapGa4Error(error, `runReport(${request.propertyId})`);
    }
  }
}

/** `webStreamData.measurementId` del primer data stream de tipo `WEB_DATA_STREAM` — `null` si la propiedad no tiene ninguno (ej. solo tiene streams de app). */
export function findWebMeasurementId(
  streams: analyticsadmin_v1beta.Schema$GoogleAnalyticsAdminV1betaDataStream[]
): string | null {
  const webStream = streams.find((stream) => stream.type === 'WEB_DATA_STREAM');
  return webStream?.webStreamData?.measurementId ?? null;
}

/** Lo que el monitoreo necesita de Analytics, venga de la cuenta de servicio o de Stape. */
export type Ga4Api = Pick<
  Ga4Client,
  'listAccountSummaries' | 'getProperty' | 'listDataStreams' | 'runReport' | 'supportsDataStreams'
>;

let cachedClient: Ga4Client | null = null;

/**
 * Cliente singleton de GA4, autenticado con `GA4_SCOPES` (solo lectura) y la
 * SA de `GOOGLE_GA4_SERVICE_ACCOUNT_JSON` — SEPARADA de la SA del agente de
 * GTM (G1 del plan). No hay variante "por credencial"/OAuth como en
 * `gtm/client.ts`: GA4 no tiene (todavía) un flujo de conexión por-cliente,
 * es siempre esta única SA leyendo lo que la organización le haya dado
 * acceso en GA4 Admin.
 */
export function getGa4Client(): Ga4Api {
  // Escritorio: sin cuenta de servicio, se usa la conexión de Stape de la persona.
  if (usesStape()) return stapeGa4Client;
  if (cachedClient) return cachedClient;
  const credentials = resolveGa4Credentials();
  const auth = new google.auth.GoogleAuth({ credentials, scopes: [...GA4_SCOPES] });
  const admin = google.analyticsadmin({ version: 'v1beta', auth, ...googleApiRetryOptions() });
  const data = google.analyticsdata({ version: 'v1beta', auth, ...googleApiRetryOptions() });
  log.info('cliente de GA4 autenticado (scope analytics.readonly, SA separada de GTM)');
  cachedClient = new Ga4Client(admin, data);
  return cachedClient;
}

/** Solo para tests: fuerza el próximo getGa4Client() a reconstruirse. */
export function resetGa4ClientCache(): void {
  cachedClient = null;
}
