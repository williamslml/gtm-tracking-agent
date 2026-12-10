import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runReport = vi.fn();

vi.mock('googleapis', () => ({
  google: {
    auth: {
      GoogleAuth: vi.fn(function () {
        return {};
      }),
    },
    analyticsadmin: vi.fn(() => ({
      accountSummaries: { list: vi.fn() },
      properties: { get: vi.fn(), dataStreams: { list: vi.fn() } },
    })),
    analyticsdata: vi.fn(() => ({ properties: { runReport } })),
  },
}));

const { db } = await import('../src/db/client.js');
const { ga4MetricsHourly, ga4MetricsPropertyDaily, ga4EventParamsHourly, publishedEventsCatalog, knowledgeEvents } =
  await import('../src/db/schema.js');
const { resetGa4ClientCache } = await import('../src/ga4/client.js');
const { fetchDailyMetrics, fetchEventSegmentation, hasExtendedQuotaBudget } = await import('../src/ga4/collector.js');
const { latestMatureDateHour } = await import('../src/ga4/time.js');
void ga4MetricsHourly;
void ga4MetricsPropertyDaily;
void ga4EventParamsHourly;
void publishedEventsCatalog;
void knowledgeEvents;
void latestMatureDateHour;
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

const TEST_TIMEZONE = 'America/Bogota';
const TEST_ALIAS = 'test-property-phase6';
const NOW = new Date('2026-09-10T15:00:00Z');

// Configurar env var para que getGa4Client no falle
process.env.GOOGLE_GA4_SERVICE_ACCOUNT_JSON = JSON.stringify({
  client_email: 'test@project.iam.gserviceaccount.com',
  private_key: 'test-key',
});

const mockMapping: Ga4PropertyMapping = {
  propertyAlias: TEST_ALIAS,
  organizationId: 'org-1',
  ga4PropertyId: '123456789',
  measurementId: 'G-XXXXXXX',
  timezone: TEST_TIMEZONE,
  isDefault: true,
  state: 'active',
  lastCollectedAt: new Date(),
  lastCensusAt: null,
  lastPropertyQuota: null,
  consecutiveFailures: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('Fase 6 — Collector métricas y segmentación', () => {
  beforeEach(() => {
    runReport.mockReset();
    // DB stubs — no-op para upserts
    const chainable = {
      then: (resolve: (value: unknown[]) => unknown) => resolve([]),
      onConflictDoUpdate: vi.fn().mockReturnThis(),
    };
    vi.spyOn(db, 'insert').mockReturnValue({ values: vi.fn().mockReturnValue(chainable) } as never);
    vi.spyOn(db, 'select').mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({ orderBy: vi.fn().mockResolvedValue([]) }),
      }),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetGa4ClientCache();
  });

  describe('Call 2 — fetchDailyMetrics', () => {
    it('retorna filas de métricas diarias de GA4', async () => {
      runReport.mockResolvedValue({
        data: {
          rows: [
            {
              dimensionValues: [{ value: '2026-09-08' }],
              metricValues: [{ value: '120' }, { value: '340' }, { value: '1500.50' }, { value: '45' }],
            },
            {
              dimensionValues: [{ value: '2026-09-09' }],
              metricValues: [{ value: '95' }, { value: '280' }, { value: '980.25' }, { value: '30' }],
            },
          ],
          metadata: { samplingMetadatas: [] },
          propertyQuota: { tokensPerDay: { remaining: 50000, consumed: 0 } },
        },
      });

      const { rows, propertyQuota } = await fetchDailyMetrics(mockMapping, {
        startDate: '2026-09-08',
        endDate: '2026-09-09',
      });

      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual({
        date: '2026-09-08',
        activeUsers: 120,
        sessions: 340,
        totalRevenue: 1500.5,
        conversions: 45,
      });
      expect(rows[1]).toEqual({
        date: '2026-09-09',
        activeUsers: 95,
        sessions: 280,
        totalRevenue: 980.25,
        conversions: 30,
      });
      expect(propertyQuota).toEqual({
        tokensPerDay: { remaining: 50000, consumed: 0 },
        tokensPerHour: null,
        tokensPerProjectPerHour: null,
      });

      expect(runReport).toHaveBeenCalledOnce();
      const call = runReport.mock.calls[0][0];
      expect(call.property).toBe('properties/123456789');
      expect(call.requestBody.dimensions).toEqual([{ name: 'date' }]);
      expect(call.requestBody.metrics).toEqual([
        { name: 'activeUsers' },
        { name: 'sessions' },
        { name: 'totalRevenue' },
        { name: 'conversions' },
      ]);
    });

    it('completa con cero el día que GA4 omite por no tener datos', async () => {
      runReport.mockResolvedValue({ data: { rows: [], metadata: { samplingMetadatas: [] } } });
      const { rows } = await fetchDailyMetrics(mockMapping, {
        startDate: '2026-09-08',
        endDate: '2026-09-08',
      });
      expect(rows).toEqual([{ date: '2026-09-08', activeUsers: 0, sessions: 0, totalRevenue: 0, conversions: 0 }]);
    });
  });

  describe('Call 3 — fetchEventSegmentation', () => {
    it('retorna filas de segmentación por device y platform', async () => {
      runReport.mockResolvedValue({
        data: {
          rows: [
            {
              dimensionValues: [
                { value: '2026090915' },
                { value: 'page_view' },
                { value: 'desktop' },
                { value: 'web' },
              ],
              metricValues: [{ value: '500' }],
            },
            {
              dimensionValues: [{ value: '2026090915' }, { value: 'page_view' }, { value: 'mobile' }, { value: 'web' }],
              metricValues: [{ value: '300' }],
            },
            {
              dimensionValues: [
                { value: '2026090915' },
                { value: 'page_view' },
                { value: 'desktop' },
                { value: 'android' },
              ],
              metricValues: [{ value: '50' }],
            },
          ],
          metadata: { samplingMetadatas: [] },
          propertyQuota: { tokensPerDay: { remaining: 50000, consumed: 0 } },
        },
      });

      const { rows, propertyQuota } = await fetchEventSegmentation(
        mockMapping,
        { startDate: '2026-09-09', endDate: '2026-09-09' },
        ['page_view'],
        NOW
      );

      const realRows = rows.filter((r) => r.count > 0);
      expect(realRows).toHaveLength(3);
      expect(realRows[0]).toEqual({
        horaLocal: '2026090915',
        eventName: 'page_view',
        deviceCategory: 'desktop',
        platform: 'web',
        count: 500,
      });
      expect(propertyQuota).toBeDefined();

      // Verificar que el relleno de ceros creó filas para combinaciones faltantes
      const zeroRows = rows.filter((r) => r.count === 0);
      expect(zeroRows.length).toBeGreaterThan(0);
    });

    it('filtra eventos fuera del set solicitado', async () => {
      runReport.mockResolvedValue({
        data: {
          rows: [
            {
              dimensionValues: [
                { value: '2026090915' },
                { value: 'page_view' },
                { value: 'desktop' },
                { value: 'web' },
              ],
              metricValues: [{ value: '100' }],
            },
            {
              dimensionValues: [
                { value: '2026090915' },
                { value: 'other_event' },
                { value: 'desktop' },
                { value: 'web' },
              ],
              metricValues: [{ value: '50' }],
            },
          ],
          metadata: { samplingMetadatas: [] },
        },
      });

      const { rows } = await fetchEventSegmentation(
        mockMapping,
        { startDate: '2026-09-09', endDate: '2026-09-09' },
        ['page_view'],
        NOW
      );

      const realRows = rows.filter((r) => r.count > 0);
      expect(realRows).toHaveLength(1);
      expect(realRows[0].eventName).toBe('page_view');
    });

    it('retorna vacío si eventNames está vacío', async () => {
      const { rows } = await fetchEventSegmentation(
        mockMapping,
        { startDate: '2026-09-09', endDate: '2026-09-09' },
        [],
        NOW
      );
      expect(rows).toEqual([]);
      expect(runReport).not.toHaveBeenCalled();
    });
  });

  describe('hasExtendedQuotaBudget', () => {
    it('retorna true si no hay cuota previa', () => {
      expect(hasExtendedQuotaBudget(null)).toBe(true);
    });

    it('retorna true si remaining > QUOTA_SAFETY_MARGIN + 2000', () => {
      expect(hasExtendedQuotaBudget({ tokensPerDay: { remaining: 3000, consumed: 0 } })).toBe(true);
    });

    it('retorna false si remaining <= QUOTA_SAFETY_MARGIN + 2000', () => {
      expect(hasExtendedQuotaBudget({ tokensPerDay: { remaining: 2500, consumed: 0 } })).toBe(false);
    });

    it('retorna true si remaining es undefined', () => {
      expect(hasExtendedQuotaBudget({ tokensPerDay: { remaining: undefined, consumed: 0 } })).toBe(true);
    });
  });
});
