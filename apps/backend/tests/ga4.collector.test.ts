/**
 * apps/backend/src/ga4/collector.ts — Fase 2 (D1-D8, D12, G3/D6). Mockea `googleapis` (Data API `runReport`) igual que
 * el resto de los tests de GA4 — nunca llamadas reales.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

const runReport = vi.fn();

vi.mock('googleapis', () => ({
  google: {
    auth: { GoogleAuth: vi.fn(function () { return {}; }) },
    analyticsadmin: vi.fn(() => ({ accountSummaries: { list: vi.fn() }, properties: { get: vi.fn(), dataStreams: { list: vi.fn() } } })),
    analyticsdata: vi.fn(() => ({ properties: { runReport } })),
  },
}));

const { db } = await import('../src/db/client.js');
const { organization, gtmProperties, knowledgeEvents, publishedEventsCatalog, ga4MetricsHourly } = await import(
  '../src/db/schema.js'
);
const { resetGa4ClientCache } = await import('../src/ga4/client.js');
const {
  computeMonitoredEventSet,
  hasQuotaBudget,
  collectPropertyMetrics,
  runGa4CollectionCycle,
  fetchDailyMetrics,
  TOP_N_EVENTS,
} = await import('../src/ga4/collector.js');
const { collectionDateRange, expectedMatureDateHours, STALE_FAILED_RUNS } = await import('../src/ga4/time.js');
const { getGa4PropertyMapping } = await import('../src/ga4/property-mapping.js');
const { ga4PropertyMappings } = await import('../src/db/schema.js');
const { latestMatureDateHour } = await import('../src/ga4/time.js');
const { AppError } = await import('../src/lib/errors.js');

const ORG_ID = 'org-ga4-collector-test';
const ALIAS = 'sitio-ga4-collector-test';
const TZ = 'America/Lima';
const NOW = new Date('2026-09-12T02:30:00Z'); // 2026-09-11 21:30 en America/Lima

// Tests de integración real con la DB + el collector (relleno de ceros por hora,
// actualización de estado de la propiedad, cuota). Bug real corregido
// (2026-09-15): la causa REAL de que el default de 5000ms quedara corto no
// era solo contención de CPU de la suite — `upsertHourlyRows` (`collector.ts`)
// hacía un await por fila, y el backfill de una propiedad nueva son hasta
// 14×24 = 336 filas secuenciales. Ahora inserta en lotes (`UPSERT_CHUNK_SIZE`,
// ver `collector.ts`); el timeout ampliado queda como margen de seguridad
// extra, no como el arreglo real.
vi.setConfig({ testTimeout: 20_000 });

beforeAll(async () => {
  await db.insert(organization).values({ id: ORG_ID, name: 'Org GA4 collector', slug: ORG_ID, createdAt: new Date() });
  await db.insert(gtmProperties).values({
    alias: ALIAS,
    accountId: '111',
    containerId: '222',
    credentialsRef: 'service_account',
    organizationId: ORG_ID,
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  resetGa4ClientCache();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('hasQuotaBudget (D8 — pre-check sin request nuevo)', () => {
  it('una foto de cuota de un día anterior (hora del Pacífico) ya no bloquea: la cuota se renovó', () => {
    const agotada = { tokensPerDay: { consumed: 199900, remaining: 100 } };
    const now = new Date('2026-06-02T20:00:00Z');
    expect(hasQuotaBudget(agotada, new Date('2026-06-01T20:00:00Z'), now)).toBe(true);
    expect(hasQuotaBudget(agotada, new Date('2026-06-02T19:00:00Z'), now)).toBe(false);
  });

  it('sin cuota logueada previa (primera corrida) → siempre hay presupuesto', () => {
    expect(hasQuotaBudget(null)).toBe(true);
  });

  it('con remaining por encima del margen de seguridad → hay presupuesto', () => {
    expect(hasQuotaBudget({ tokensPerDay: { consumed: 100, remaining: 5000 } })).toBe(true);
  });

  it('con remaining por debajo del margen de seguridad → sin presupuesto', () => {
    expect(hasQuotaBudget({ tokensPerDay: { consumed: 199900, remaining: 100 } })).toBe(false);
  });
});

describe('computeMonitoredEventSet (G3/D6)', () => {
  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-TEST',
    timezone: TZ,
    isDefault: true,
    state: 'active',
    lastCollectedAt: null,
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('candidatos = published_events_catalog activo del alias ∪ knowledge_events de la organización', async () => {
    await db.insert(knowledgeEvents).values({
      id: 'ke-event-set-a',
      organizationId: ORG_ID,
      name: 'evento_solo_knowledge',
      description: 'x',
      protectionLevel: 'custom',
      createdAt: new Date(),
    });
    await db.insert(publishedEventsCatalog).values({
      id: 'cat-event-set-a',
      propertyAlias: ALIAS,
      eventName: 'evento_solo_catalogo',
      tagName: 't',
      triggerName: 'tr',
      triggerCondition: 'c',
      parameters: [],
      status: 'active',
      containerVersionId: '1',
      publishedAt: new Date('2020-01-01'), // viejo, no entra por "recién publicado"
      approvedBy: 'a@b.com',
    });

    const { candidates } = await computeMonitoredEventSet(mapping, NOW);
    expect(candidates).toEqual(expect.arrayContaining(['evento_solo_knowledge', 'evento_solo_catalogo']));
  });

  it('un evento sin ninguna fila histórica local entra al set consultado (arranque en frío), aunque no tenga volumen', async () => {
    const { queried } = await computeMonitoredEventSet(mapping, NOW);
    expect(queried).toEqual(expect.arrayContaining(['evento_solo_knowledge', 'evento_solo_catalogo']));
  });

  it('un evento publicado hace más de 7 días, sin volumen y ya con historial (no arranque en frío) queda FUERA del set consultado si no entra en el top-N', async () => {
    // Sembramos 1 fila histórica en 0 para que dejemos de considerarlo "arranque en frío" — con TOP_N=30 y 31 eventos con más volumen, este debería quedar afuera.
    await db.insert(ga4MetricsHourly).values({
      propertyAlias: ALIAS,
      horaLocal: latestMatureDateHour(NOW, TZ),
      eventName: 'evento_solo_catalogo',
      count: 0,
      dataState: 'exact',
      createdAt: new Date(),
    });
    const highVolumeNames = Array.from({ length: TOP_N_EVENTS }, (_, i) => `evento_alto_volumen_${i}`);
    await db.insert(knowledgeEvents).values(
      highVolumeNames.map((name) => ({
        id: `ke-${name}`,
        organizationId: ORG_ID,
        name,
        description: 'x',
        protectionLevel: 'custom' as const,
        createdAt: new Date(),
      }))
    );
    await db.insert(ga4MetricsHourly).values(
      highVolumeNames.map((name) => ({
        propertyAlias: ALIAS,
        horaLocal: latestMatureDateHour(NOW, TZ),
        eventName: name,
        count: 1000,
        dataState: 'exact' as const,
        createdAt: new Date(),
      }))
    );

    const { queried } = await computeMonitoredEventSet(mapping, NOW);
    expect(queried).not.toContain('evento_solo_catalogo');
    expect(queried).toEqual(expect.arrayContaining(highVolumeNames));
  });
});

describe('collectPropertyMetrics', () => {
  const ALIAS_2 = 'sitio-ga4-collector-test-2';
  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS_2,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-TEST',
    timezone: TZ,
    isDefault: true,
    state: 'active',
    lastCollectedAt: null,
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };

  beforeAll(async () => {
    await db.insert(gtmProperties).values({
      alias: ALIAS_2,
      accountId: '111',
      containerId: '223',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    await db.insert(knowledgeEvents).values({
      id: 'ke-collect-purchase',
      organizationId: ORG_ID,
      name: 'purchase',
      description: 'x',
      protectionLevel: 'custom',
      createdAt: new Date(),
    });
    // `collectPropertyMetrics` recibe el mapping ya resuelto (no lo vuelve a
    // leer de la db), pero SÍ escribe su estado (`updateGa4CollectorState`)
    // contra la fila real — tiene que existir para que el UPDATE pegue.
    await db.insert(ga4PropertyMappings).values({
      propertyAlias: ALIAS_2,
      organizationId: ORG_ID,
      ga4PropertyId: mapping.ga4PropertyId,
      measurementId: mapping.measurementId,
      timezone: mapping.timezone,
      state: 'active',
      createdAt: new Date(),
    });
  });

  it('persiste filas de "runReport", rellena ceros para horas sin datos, y guarda la PropertyQuota (D2)', async () => {
    const matureHour = latestMatureDateHour(NOW, TZ);
    runReport.mockResolvedValueOnce({
      data: {
        rows: [
          {
            dimensionValues: [{ value: matureHour }, { value: 'purchase' }],
            metricValues: [{ value: '42' }],
          },
        ],
        metadata: {},
        propertyQuota: { tokensPerDay: { consumed: 10, remaining: 199990 } },
      },
    });

    await collectPropertyMetrics(mapping, NOW);

    const rows = await db
      .select()
      .from(ga4MetricsHourly)
      .where(and(eq(ga4MetricsHourly.propertyAlias, ALIAS_2), eq(ga4MetricsHourly.eventName, 'purchase')));
    const matureRow = rows.find((r) => r.horaLocal === matureHour);
    expect(matureRow?.count).toBe(42);
    // Debe haber más de 1 fila (relleno de ceros para el resto de las horas maduras del rango pedido).
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.filter((r) => r.count === 0).length).toBeGreaterThan(0);

    const updated = await getGa4PropertyMapping(ALIAS_2);
    expect(updated?.lastCollectedAt).toBeInstanceOf(Date);
    expect(updated?.lastPropertyQuota).toEqual({
      tokensPerDay: { consumed: 10, remaining: 199990 },
      tokensPerHour: null,
      tokensPerProjectPerHour: null,
    });
  });

  it('marca approx cuando la respuesta trae samplingMetadatas', async () => {
    await db.delete(ga4MetricsHourly).where(eq(ga4MetricsHourly.propertyAlias, ALIAS_2));
    const matureHour = latestMatureDateHour(NOW, TZ);
    runReport.mockResolvedValueOnce({
      data: {
        rows: [{ dimensionValues: [{ value: matureHour }, { value: 'purchase' }], metricValues: [{ value: '7' }] }],
        metadata: { samplingMetadatas: [{ samplesReadCount: '100', samplingSpaceSize: '1000' }] },
      },
    });
    await collectPropertyMetrics(mapping, NOW);
    const [row] = await db
      .select()
      .from(ga4MetricsHourly)
      .where(
        and(
          eq(ga4MetricsHourly.propertyAlias, ALIAS_2),
          eq(ga4MetricsHourly.horaLocal, matureHour),
          eq(ga4MetricsHourly.eventName, 'purchase')
        )
      );
    expect(row.dataState).toBe('approx');
    expect(row.samplingSpaceSize).toBe(1000);
  });
});

describe('runGa4CollectionCycle', () => {
  const ALIAS_3 = 'sitio-ga4-collector-test-quota';
  const ALIAS_4 = 'sitio-ga4-collector-test-stale';

  beforeAll(async () => {
    await db.insert(gtmProperties).values([
      { alias: ALIAS_3, accountId: '111', containerId: '224', credentialsRef: 'service_account', organizationId: ORG_ID },
      { alias: ALIAS_4, accountId: '111', containerId: '225', credentialsRef: 'service_account', organizationId: ORG_ID },
    ]);
  });

  it('salta una propiedad sin presupuesto de cuota (D8) sin llamar a runReport', async () => {
    const now = new Date();
    await db.insert(ga4PropertyMappings).values({
      propertyAlias: ALIAS_3,
      organizationId: ORG_ID,
      ga4PropertyId: '1',
      measurementId: 'G-1',
      timezone: TZ,
      state: 'active',
      lastPropertyQuota: { tokensPerDay: { consumed: 199990, remaining: 10 } },
      createdAt: now,
    });
    const result = await runGa4CollectionCycle(now);
    expect(result.skippedByQuota).toContain(ALIAS_3);
  });

  it('el tiempo con la app cerrada no desconecta: recién tras STALE_FAILED_RUNS fallos seguidos', async () => {
    const now = new Date('2026-09-12T12:00:00Z');
    const veryOld = new Date(now.getTime() - 10 * 24 * 3600_000); // 10 días sin abrir
    await db.insert(ga4PropertyMappings).values({
      propertyAlias: ALIAS_4,
      organizationId: ORG_ID,
      ga4PropertyId: '1',
      measurementId: 'G-1',
      timezone: TZ,
      state: 'active',
      lastCollectedAt: veryOld,
      createdAt: veryOld,
    });
    runReport.mockRejectedValue(new AppError('GA4_API_ERROR', 'boom'));

    const first = await runGa4CollectionCycle(now);
    expect(first.markedDisconnected).not.toContain(ALIAS_4);
    expect(await getGa4PropertyMapping(ALIAS_4)).toMatchObject({ state: 'active', consecutiveFailures: 1 });

    await db
      .update(ga4PropertyMappings)
      .set({ consecutiveFailures: STALE_FAILED_RUNS - 1 })
      .where(eq(ga4PropertyMappings.propertyAlias, ALIAS_4));
    const last = await runGa4CollectionCycle(now);
    expect(last.markedDisconnected).toContain(ALIAS_4);
    expect((await getGa4PropertyMapping(ALIAS_4))?.state).toBe('disconnected');
  }, 20000);

  it('una corrida exitosa reinicia el contador de fallos', async () => {
    await db
      .update(ga4PropertyMappings)
      .set({ state: 'active', consecutiveFailures: 7, lastCensusAt: new Date(), lastPropertyQuota: null })
      .where(eq(ga4PropertyMappings.propertyAlias, ALIAS_4));
    runReport.mockResolvedValue({ data: { rows: [], metadata: {} } });

    const result = await runGa4CollectionCycle(new Date());

    expect(result.collected).toContain(ALIAS_4);
    expect((await getGa4PropertyMapping(ALIAS_4))?.consecutiveFailures).toBe(0);
  }, 20000);
});

// Los reportes reales omiten lo que está en cero y no vienen ordenados.
describe('huecos, ceros y orden', () => {
  const ALIAS_5 = 'sitio-ga4-collector-test-gap';
  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS_5,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-TEST',
    timezone: TZ,
    isDefault: true,
    state: 'active',
    lastCollectedAt: new Date('2026-09-05T02:30:00Z'),
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('pide desde la última corrida exitosa, con tope de 30 días', () => {
    const range = (last: string) => collectionDateRange(NOW, TZ, new Date(last));
    // Corrida horaria normal: ayer + hoy (en Lima NOW es 2026-09-11).
    expect(range('2026-09-12T01:30:00Z')).toEqual({ startDate: '2026-09-10', endDate: '2026-09-11' });
    expect(range('2026-09-05T02:30:00Z')).toEqual({ startDate: '2026-09-04', endDate: '2026-09-11' });
    expect(range('2026-01-01T00:00:00Z')).toEqual({ startDate: '2026-08-12', endDate: '2026-09-11' });
  });

  it('las horas esperadas siguen el huso de la propiedad, no el del equipo', () => {
    for (const timezone of ['Europe/Madrid', 'Asia/Tokyo', 'America/Lima']) {
      const hours = expectedMatureDateHours({ startDate: '2026-09-08', endDate: '2026-09-08' }, NOW, timezone);
      expect(hours).toHaveLength(24);
      expect([hours[0], hours.at(-1)]).toEqual(['2026090800', '2026090823']);
    }
  });

  it('métricas diarias: ordena y completa con ceros los días omitidos', async () => {
    const day = (date: string, users: string) => ({
      dimensionValues: [{ value: date }],
      metricValues: [{ value: users }, { value: '1' }, { value: '0' }, { value: '0' }],
    });
    runReport.mockResolvedValueOnce({ data: { rows: [day('20260910', '5'), day('20260908', '3')] } });

    const { rows } = await fetchDailyMetrics(mapping, { startDate: '2026-09-07', endDate: '2026-09-11' }, NOW);

    expect(rows.map((row) => [row.date, row.activeUsers])).toEqual([
      ['2026-09-07', 0],
      ['2026-09-08', 3],
      ['2026-09-09', 0],
      ['2026-09-10', 5],
      ['2026-09-11', 0],
    ]);
  });

  it('rellena el hueco completo y lee todas las páginas sin convertir datos en ceros', async () => {
    await db.insert(gtmProperties).values({
      alias: ALIAS_5,
      accountId: '111',
      containerId: '226',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    const row = (dateHour: string, count: string) => ({
      dimensionValues: [{ value: dateHour }, { value: 'purchase' }],
      metricValues: [{ value: count }],
    });
    runReport
      .mockResolvedValueOnce({ data: { rows: [row('2026090912', '9')], rowCount: 2 } })
      .mockResolvedValueOnce({ data: { rows: [row('2026090512', '4')], rowCount: 2 } })
      .mockResolvedValue({ data: { rows: [] } });

    await collectPropertyMetrics(mapping, NOW);

    expect(runReport.mock.calls[0]![0].requestBody.dateRanges).toEqual([{ startDate: '2026-09-04', endDate: '2026-09-11' }]);
    expect(runReport.mock.calls[1]![0].requestBody.offset).toBe('1');
    const stored = await db
      .select()
      .from(ga4MetricsHourly)
      .where(and(eq(ga4MetricsHourly.propertyAlias, ALIAS_5), eq(ga4MetricsHourly.eventName, 'purchase')));
    const counts = new Map(stored.map((item) => [item.horaLocal, item.count]));
    expect(counts.get('2026090912')).toBe(9);
    expect(counts.get('2026090512')).toBe(4);
    expect(counts.get('2026090712')).toBe(0);
  });

  it('un reporte incompleto no guarda nada', async () => {
    runReport.mockResolvedValueOnce({ data: { rows: [], rowCount: 10 } });
    await expect(fetchDailyMetrics(mapping, { startDate: '2026-09-07', endDate: '2026-09-11' }, NOW)).rejects.toThrow(
      /incompleto/
    );
  });
});
