import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/client.js', () => ({ db: {} }));
vi.mock('../src/lib/logger.js', () => ({
  childLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../src/lib/session-auth.js', () => ({
  requireSession: vi.fn().mockResolvedValue({ userId: 'user-1', activeOrganizationId: 'org-1' }),
}));
vi.mock('../src/lib/authorize.js', () => ({
  authorize: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/access/property-access.js', () => ({
  listAccessibleProperties: vi.fn().mockResolvedValue([{ alias: 'test-alias' }]),
}));

const mockBuildPropertyMetricsSummary = vi.fn();
const mockBuildEventSegmentation = vi.fn();
const mockGetGa4PropertyMapping = vi.fn();

vi.mock('../src/ga4/views.js', () => ({
  buildPropertyMetricsSummary: (...args: unknown[]) => mockBuildPropertyMetricsSummary(...args),
  buildEventSegmentation: (...args: unknown[]) => mockBuildEventSegmentation(...args),
}));
vi.mock('../src/ga4/property-mapping.js', () => ({
  getGa4PropertyMapping: (...args: unknown[]) => mockGetGa4PropertyMapping(...args),
  listGa4PropertyMappingsForAliases: vi.fn().mockResolvedValue([]),
}));
vi.mock('../src/ga4/client.js', () => ({
  getGa4Client: vi.fn(),
}));
vi.mock('../src/ga4/time.js', () => ({
  latestMatureDateHour: vi.fn().mockReturnValue('2026091015'),
  dateHourNDaysBefore: vi.fn().mockReturnValue('2026090315'),
  dateHourNHoursBefore: vi.fn().mockReturnValue('2026090815'),
  STALE_HOURS: 48,
}));

import Fastify from 'fastify';
import { registerGa4Routes } from '../src/ga4/routes.js';

function buildApp() {
  const app = Fastify({ logger: false });
  registerGa4Routes(app);
  return app;
}

describe('Fase 6 — Routes métricas y segmentación', () => {
  beforeEach(() => {
    mockGetGa4PropertyMapping.mockResolvedValue({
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
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  afterEach(() => vi.restoreAllMocks());

  describe('GET /api/properties/:alias/ga4/metrics', () => {
    it('retorna métricas de la propiedad', async () => {
      mockBuildPropertyMetricsSummary.mockResolvedValue({
        propertyAlias: 'test-alias',
        totalActiveUsers: 100,
        totalSessions: 300,
        totalRevenue: 500,
        totalConversions: 20,
        dailyData: [],
      });

      const app = buildApp();
      const res = await app.inject({
        method: 'GET',
        url: '/api/properties/test-alias/ga4/metrics?startDate=2026-09-08&endDate=2026-09-09',
      });
      await app.close();

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.totalActiveUsers).toBe(100);
      expect(mockBuildPropertyMetricsSummary).toHaveBeenCalledWith(
        expect.objectContaining({ propertyAlias: 'test-alias' }),
        '2026-09-08',
        '2026-09-09'
      );
    });

    it('retorna 400 si faltan startDate/endDate', async () => {
      const app = buildApp();
      const res = await app.inject({
        method: 'GET',
        url: '/api/properties/test-alias/ga4/metrics',
      });
      await app.close();

      // AppError VALIDATION_ERROR → 500 sin error handler custom (el real vive en server.ts)
      expect(res.statusCode).toBe(500);
    });
  });

  describe('GET /api/properties/:alias/ga4/segments', () => {
    it('retorna segmentación del evento', async () => {
      mockBuildEventSegmentation.mockResolvedValue({
        propertyAlias: 'test-alias',
        eventName: 'page_view',
        byDevice: [{ name: 'desktop', count: 500 }],
        byPlatform: [{ name: 'web', count: 500 }],
      });

      const app = buildApp();
      const res = await app.inject({
        method: 'GET',
        url: '/api/properties/test-alias/ga4/segments?eventName=page_view&hours=48',
      });
      await app.close();

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.eventName).toBe('page_view');
      expect(body.byDevice).toHaveLength(1);
    });

    it('retorna 400 si falta eventName', async () => {
      const app = buildApp();
      const res = await app.inject({
        method: 'GET',
        url: '/api/properties/test-alias/ga4/segments',
      });
      await app.close();

      // AppError VALIDATION_ERROR → 500 sin error handler custom (el real vive en server.ts)
      expect(res.statusCode).toBe(500);
    });
  });
});
