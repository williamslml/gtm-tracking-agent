/** Analytics por Stape: nombres de argumentos y forma de las respuestas. */
import { describe, it, expect, vi } from 'vitest';
import { createStapeGa4Client } from '../src/ga4/stape-client.js';

const clientWith = (response: unknown) => {
  const call = vi.fn(async () => response);
  return { call, client: createStapeGa4Client(call, () => 'persona') };
};

describe('createStapeGa4Client', () => {
  it('pide el reporte con nombres snake_case y lo devuelve como la API de Google', async () => {
    const { call, client } = clientWith({
      dimension_headers: [{ name: 'eventName' }],
      metric_headers: [{ name: 'eventCount' }],
      rows: [{ dimension_values: [{ value: 'purchase' }], metric_values: [{ value: '3' }] }],
      row_count: 1,
      property_quota: { tokens_per_day: { consumed: 1, remaining: 99 } },
    });

    const { report, propertyQuota } = await client.runReport({
      propertyId: '123',
      dateRanges: [{ startDate: '7daysAgo', endDate: 'today' }],
      dimensions: ['eventName'],
      metrics: ['eventCount'],
    });

    expect(call).toHaveBeenCalledWith('agent', 'persona', 'ga4', 'run_report', {
      property_id: '123',
      date_ranges: [{ start_date: '7daysAgo', end_date: 'today' }],
      dimensions: ['eventName'],
      metrics: ['eventCount'],
      return_property_quota: true,
    });
    expect(report.rows?.[0]?.dimensionValues?.[0]?.value).toBe('purchase');
    expect(report.rowCount).toBe(1);
    expect(propertyQuota?.tokensPerDay?.remaining).toBe(99);
  });

  it('una respuesta que no es un reporte es un error, no un reporte vacío', async () => {
    const { client } = clientWith({ message: 'algo raro' });
    await expect(
      client.runReport({ propertyId: '1', dateRanges: [], dimensions: [], metrics: [] })
    ).rejects.toThrow();
  });

  it('lee cuentas y detalle de propiedad', async () => {
    const summaries = clientWith([{ display_name: 'Cuenta', property_summaries: [{ property: 'properties/9', display_name: 'Web' }] }]);
    expect((await summaries.client.listAccountSummaries())[0]?.propertySummaries?.[0]?.displayName).toBe('Web');

    const details = clientWith({ result: { time_zone: 'America/Lima' } });
    expect((await details.client.getProperty('9')).timeZone).toBe('America/Lima');
  });
});
