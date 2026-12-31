/** Lecturas de GA4 en vivo. No se guarda ninguna métrica. */
import { AppError } from '../lib/errors.js';
import { getProperty, setGa4Link, setOtherGa4, type GtmPropertyRecord, listProperties } from '../gtm/client.js';
import { stapeGa4Client, type Ga4Api, type Ga4CustomDimension, type Ga4ReportRequest } from './stape-client.js';

const PAGE_SIZE = 50_000;

let api: Ga4Api = stapeGa4Client;
export function setGa4ApiForTests(replacement: Ga4Api | null): void {
  api = replacement ?? stapeGa4Client;
}

export interface Ga4Link {
  propertyAlias: string;
  ga4PropertyId: string;
  timezone: string;
}

export function ga4LinkOf(property: GtmPropertyRecord): Ga4Link | null {
  return property.ga4PropertyId && property.timezone
    ? { propertyAlias: property.alias, ga4PropertyId: property.ga4PropertyId, timezone: property.timezone }
    : null;
}

export async function requireGa4Link(propertyAlias: string): Promise<Ga4Link> {
  const link = ga4LinkOf(await getProperty(propertyAlias));
  if (!link)
    throw new AppError(
      'GA4_NOT_FOUND',
      `"${propertyAlias}" no tiene una propiedad de GA4 vinculada. Vincúlala con gtm_link_ga4.`
    );
  return link;
}

const MAX_OTHER_GA4 = 5;

/** La conexión llega a varios clientes: una GA4 que ya usa otro no se vincula. */
async function assertSameClient(property: GtmPropertyRecord, ga4PropertyId: string): Promise<void> {
  const taken = (await listProperties({ includeDisconnected: true })).some(
    (other) =>
      other.client !== property.client &&
      (other.ga4PropertyId === ga4PropertyId || other.otherGa4.some((link) => link.propertyId === ga4PropertyId))
  );
  if (taken) throw new AppError('VALIDATION_ERROR', `La propiedad de GA4 "${ga4PropertyId}" ya es de otro cliente.`);
}

export async function linkGa4(
  propertyAlias: string,
  ga4PropertyId: string,
  measurementId: string | null
): Promise<GtmPropertyRecord> {
  await assertSameClient(await getProperty(propertyAlias), ga4PropertyId);
  const { timeZone } = await api.getProperty(ga4PropertyId);
  if (!timeZone)
    throw new AppError('GA4_API_ERROR', `La propiedad de GA4 "${ga4PropertyId}" no informó su zona horaria.`);
  return setGa4Link(propertyAlias, { ga4PropertyId, measurementId, timezone: timeZone });
}

/** Otra GA4 a la que también envía esa propiedad. La principal sigue siendo la que se vigila. */
export async function linkOtherGa4(
  propertyAlias: string,
  ga4PropertyId: string,
  measurementId: string | null
): Promise<GtmPropertyRecord> {
  const property = await getProperty(propertyAlias);
  if (!property.ga4PropertyId)
    throw new AppError('VALIDATION_ERROR', `"${propertyAlias}" no tiene una GA4 principal. Vincúlala primero.`);
  if (property.ga4PropertyId === ga4PropertyId) return property;
  await assertSameClient(property, ga4PropertyId);
  if (
    property.otherGa4.length >= MAX_OTHER_GA4 &&
    !property.otherGa4.some((link) => link.propertyId === ga4PropertyId)
  ) {
    throw new AppError('VALIDATION_ERROR', `Una propiedad admite hasta ${MAX_OTHER_GA4} GA4 además de la principal.`);
  }
  await api.getProperty(ga4PropertyId);
  const previous = property.otherGa4.find((link) => link.propertyId === ga4PropertyId);
  const link = { propertyId: ga4PropertyId, measurementId: measurementId ?? previous?.measurementId ?? null };
  return setOtherGa4(propertyAlias, [...property.otherGa4.filter((item) => item.propertyId !== ga4PropertyId), link]);
}

/** Sin ID quita todo. Con uno, solo ese: si es la principal, quita el vínculo entero. */
export async function unlinkGa4(propertyAlias: string, ga4PropertyId?: string): Promise<GtmPropertyRecord> {
  const property = await getProperty(propertyAlias);
  if (!ga4PropertyId || ga4PropertyId === property.ga4PropertyId) return setGa4Link(propertyAlias, null);
  return setOtherGa4(
    propertyAlias,
    property.otherGa4.filter((link) => link.propertyId !== ga4PropertyId)
  );
}

/** Parámetros que el cliente registró en GA4 como dimensiones personalizadas. */
export async function readCustomDefinitions(link: Ga4Link): Promise<Ga4CustomDimension[]> {
  if (!api.listCustomDimensions)
    throw new AppError('GA4_API_ERROR', 'No se pueden leer las dimensiones personalizadas.');
  return api.listCustomDimensions(link.ga4PropertyId);
}

export interface Ga4Rows {
  rows: Array<{ dimensions: string[]; metrics: number[] }>;
  /** Google estimó una parte con una muestra. */
  sampled: boolean;
  /** Google agrupó valores en «(other)»: puede faltar algún evento. */
  grouped: boolean;
  /** Google ocultó filas con pocos usuarios: lo que falta no es un cero comprobado. */
  thresholded: boolean;
  /** Se llegó al tope de filas pedido y quedaron otras. */
  truncated?: boolean;
}

/** Todas las páginas. Si falta una parte, falla: un reporte incompleto parecería una caída. */
export async function runFullReport(
  request: Omit<Ga4ReportRequest, 'limit' | 'offset'>,
  maxRows = Infinity
): Promise<Ga4Rows> {
  const result: Ga4Rows = { rows: [], sampled: false, grouped: false, thresholded: false };
  for (;;) {
    const report = await api.runReport({ ...request, limit: PAGE_SIZE, offset: result.rows.length });
    const page = report.rows ?? [];
    for (const row of page) {
      result.rows.push({
        dimensions: (row.dimensionValues ?? []).map((item) => item.value ?? ''),
        metrics: (row.metricValues ?? []).map((item) => Number(item.value ?? 0)),
      });
    }
    result.sampled ||= (report.metadata?.samplingMetadatas?.length ?? 0) > 0;
    result.grouped ||= report.metadata?.dataLossFromOtherRow === true;
    result.thresholded ||= report.metadata?.subjectToThresholding === true;
    // Sin `rowCount`, una página llena puede no ser la última.
    if (report.rowCount == null ? page.length < PAGE_SIZE : result.rows.length >= report.rowCount) return result;
    if (result.rows.length >= maxRows) return { ...result, truncated: true };
    if (page.length === 0)
      throw new AppError('GA4_API_ERROR', 'GA4 devolvió un reporte incompleto. Inténtalo nuevamente.');
  }
}

export const isoDay = (ga4Date: string) => `${ga4Date.slice(0, 4)}-${ga4Date.slice(4, 6)}-${ga4Date.slice(6, 8)}`;

export async function readDailyEventCounts(
  link: Ga4Link,
  startDate: string,
  endDate: string
): Promise<{ counts: Map<string, Map<string, number>> } & Pick<Ga4Rows, 'sampled' | 'grouped' | 'thresholded'>> {
  const { rows, sampled, grouped, thresholded } = await runFullReport({
    propertyId: link.ga4PropertyId,
    dateRanges: [{ startDate, endDate }],
    dimensions: ['date', 'eventName'],
    metrics: ['eventCount'],
  });
  const counts = new Map<string, Map<string, number>>();
  for (const { dimensions, metrics } of rows) {
    const [date = '', eventName = ''] = dimensions;
    const byDay = counts.get(eventName) ?? new Map<string, number>();
    byDay.set(isoDay(date), (byDay.get(isoDay(date)) ?? 0) + (metrics[0] ?? 0));
    counts.set(eventName, byDay);
  }
  return { counts, sampled, grouped, thresholded };
}

export interface PropertyMetrics {
  activeUsers: number;
  sessions: number;
  totalRevenue: number;
  keyEvents: number;
}

/** Totales del período. Los usuarios activos se piden juntos: sumarlos por día contaría varias veces a la misma persona. */
export async function readPropertyMetrics(link: Ga4Link, startDate: string, endDate: string): Promise<PropertyMetrics> {
  const { rows } = await runFullReport({
    propertyId: link.ga4PropertyId,
    dateRanges: [{ startDate, endDate }],
    dimensions: [],
    metrics: ['activeUsers', 'sessions', 'totalRevenue', 'keyEvents'],
  });
  const [activeUsers = 0, sessions = 0, totalRevenue = 0, keyEvents = 0] = rows[0]?.metrics ?? [];
  return { activeUsers, sessions, totalRevenue, keyEvents };
}

export async function readEventBreakdown(link: Ga4Link, eventName: string, startDate: string, endDate: string) {
  const by = async (dimension: string) => {
    const { rows } = await runFullReport({
      propertyId: link.ga4PropertyId,
      dateRanges: [{ startDate, endDate }],
      dimensions: ['eventName', dimension],
      metrics: ['eventCount'],
    });
    return rows
      .filter((row) => row.dimensions[0] === eventName)
      .map((row) => ({ name: row.dimensions[1] ?? '', count: row.metrics[0] ?? 0 }))
      .sort((a, b) => b.count - a.count);
  };
  const [byDevice, byPlatform] = await Promise.all([by('deviceCategory'), by('platform')]);
  return { byDevice, byPlatform };
}
