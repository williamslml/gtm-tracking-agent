import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../src/db/client.js', () => ({ db: { select: vi.fn() } }));
vi.mock('../src/lib/logger.js', () => ({
  childLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { db } from '../src/db/client.js';
import { buildEventCountSummary, buildPropertyMetricsSummary, buildEventSegmentation } from '../src/ga4/views.js';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

const mockMapping: Ga4PropertyMapping = {
  propertyAlias: 'test-alias',
  organizationId: 'org-1',
  ga4PropertyId: '123456',
  measurementId: 'G-TEST',
  timezone: 'America/Bogota',
  isDefault: true,
  state: 'active',
  lastCollectedAt: new Date(),
  lastCensusAt: null,
  lastPropertyQuota: null,
  consecutiveFailures: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function mockSelectChain(rows: Array<Record<string, unknown>>) {
  const chain = {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        orderBy: vi.fn().mockResolvedValue(rows),
      }),
    }),
  };
  return chain;
}

describe('Fase 6 — Views de métricas y segmentación', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('buildPropertyMetricsSummary', () => {
    it('retorna métricas agregadas y serie diaria', async () => {
      vi.mocked(db.select).mockReturnValue(
        mockSelectChain([
          { date: '2026-09-08', activeUsers: 100, sessions: 300, totalRevenue: 500.5, conversions: 20 },
          { date: '2026-09-09', activeUsers: 80, sessions: 250, totalRevenue: 300.25, conversions: 15 },
        ]) as never
      );

      const result = await buildPropertyMetricsSummary(mockMapping, '2026-09-08', '2026-09-09');

      expect(result.propertyAlias).toBe('test-alias');
      expect(result.totalActiveUsers).toBe(180);
      expect(result.totalSessions).toBe(550);
      expect(result.totalRevenue).toBeCloseTo(800.75);
      expect(result.totalConversions).toBe(35);
      expect(result.dailyData).toHaveLength(2);
      expect(result.dailyData[0].date).toBe('2026-09-08');
    });

    it('retorna ceros si no hay datos', async () => {
      vi.mocked(db.select).mockReturnValue(mockSelectChain([]) as never);

      const result = await buildPropertyMetricsSummary(mockMapping, '2026-09-08', '2026-09-08');

      expect(result.totalActiveUsers).toBe(0);
      expect(result.totalSessions).toBe(0);
      expect(result.totalRevenue).toBe(0);
      expect(result.totalConversions).toBe(0);
      expect(result.dailyData).toEqual([]);
    });
  });

  describe('buildEventCountSummary', () => {
    it('suma únicamente las horas del rango solicitado y conserva la serie', async () => {
      vi.mocked(db.select).mockReturnValue(
        mockSelectChain([
          { horaLocal: '2026090809', count: 4 },
          { horaLocal: '2026090810', count: 9 },
        ]) as never
      );

      const result = await buildEventCountSummary(mockMapping, 'purchase', '2026-09-08', '2026-09-08');

      expect(result).toMatchObject({
        propertyAlias: 'test-alias',
        eventName: 'purchase',
        startDate: '2026-09-08',
        endDate: '2026-09-08',
        totalCount: 13,
      });
      expect(result.hourlyData).toEqual([
        { dateHour: '2026090809', count: 4 },
        { dateHour: '2026090810', count: 9 },
      ]);
    });
  });

  describe('buildEventSegmentation', () => {
    it('retorna segmentación por device y platform', async () => {
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([
            { deviceCategory: 'desktop', platform: 'web', count: 500 },
            { deviceCategory: 'mobile', platform: 'web', count: 300 },
            { deviceCategory: 'desktop', platform: 'android', count: 50 },
            { deviceCategory: 'tablet', platform: 'ios', count: 20 },
          ]),
        }),
      } as never);

      const result = await buildEventSegmentation(mockMapping, 'page_view', 48);

      expect(result.propertyAlias).toBe('test-alias');
      expect(result.eventName).toBe('page_view');
      expect(result.byDevice).toEqual([
        { name: 'desktop', count: 550 },
        { name: 'mobile', count: 300 },
        { name: 'tablet', count: 20 },
      ]);
      expect(result.byPlatform).toEqual([
        { name: 'web', count: 800 },
        { name: 'android', count: 50 },
        { name: 'ios', count: 20 },
      ]);
    });

    it('retorna arreglos vacíos si no hay datos', async () => {
      vi.mocked(db.select).mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
        }),
      } as never);

      const result = await buildEventSegmentation(mockMapping, 'page_view', 48);

      expect(result.byDevice).toEqual([]);
      expect(result.byPlatform).toEqual([]);
    });
  });
});
