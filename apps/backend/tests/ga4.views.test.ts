/**
 * apps/backend/src/ga4/views.ts — Fase 3 del Monitoreo GA4 (sección 5
 * "Health status + dashboard"). db real de
 * test (sin mockear `googleapis`: no llama a GA4, solo lee
 * `ga4_metrics_hourly`/`ga4_metrics_baselines` vía el evaluador de Fase 2).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { organization, gtmProperties, knowledgeEvents, ga4MetricsHourly } from '../src/db/schema.js';
import { recalculateBaselines } from '../src/ga4/evaluator.js';
import { latestMatureDateHour, dateHourNDaysBefore } from '../src/ga4/time.js';
import { buildPropertyHealthView, buildGa4Overview, buildEventTrendSeries, severityForEventHealth } from '../src/ga4/views.js';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

describe('severityForEventHealth (pura, 9.6)', () => {
  it('caido → critical', () => {
    expect(severityForEventHealth('caido', false)).toBe('critical');
  });
  it('degradado → attention (incluso con anomalousRise, no debería pasar junto pero la prioridad es la caída)', () => {
    expect(severityForEventHealth('degradado', false)).toBe('attention');
  });
  it('normal con anomalousRise → growth', () => {
    expect(severityForEventHealth('normal', true)).toBe('growth');
  });
  it('normal sin anomalousRise → normal', () => {
    expect(severityForEventHealth('normal', false)).toBe('normal');
  });
  it('sin_datos → sin severidad (null), nunca normal', () => {
    expect(severityForEventHealth('sin_datos', false)).toBeNull();
    expect(severityForEventHealth('sin_datos', true)).toBeNull();
  });
});

describe('buildPropertyHealthView / buildGa4Overview (db real)', () => {
  const ORG_ID = 'org-ga4-views-test';
  const ALIAS = 'sitio-ga4-views-test';
  const TZ = 'America/Lima';
  const NOW = new Date('2026-09-12T02:30:00Z');

  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-VIEWS1',
    timezone: TZ,
    isDefault: true,
    state: 'active',
    lastCollectedAt: NOW,
    lastCensusAt: null,
    lastPropertyQuota: null,
    consecutiveFailures: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };

  const matureHour = latestMatureDateHour(NOW, TZ);

  beforeAll(async () => {
    await db.insert(organization).values({ id: ORG_ID, name: 'Org GA4 views', slug: ORG_ID, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: ALIAS,
      accountId: '111',
      containerId: '222',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    await db.insert(knowledgeEvents).values([
      { id: 'ke-views-purchase', organizationId: ORG_ID, name: 'purchase', description: 'Compra', protectionLevel: 'custom', createdAt: new Date() },
    ]);

    // 3 semanas estables (~100) para la baseline + la hora actual bien arriba (anomalousRise/growth).
    await db.insert(ga4MetricsHourly).values([
      { propertyAlias: ALIAS, horaLocal: dateHourNDaysBefore(matureHour, 7, TZ), eventName: 'purchase', count: 98, dataState: 'exact' as const, createdAt: new Date() },
      { propertyAlias: ALIAS, horaLocal: dateHourNDaysBefore(matureHour, 14, TZ), eventName: 'purchase', count: 100, dataState: 'exact' as const, createdAt: new Date() },
      { propertyAlias: ALIAS, horaLocal: dateHourNDaysBefore(matureHour, 21, TZ), eventName: 'purchase', count: 102, dataState: 'exact' as const, createdAt: new Date() },
      // "período previo homólogo" (mismo slot, 7 días antes) — distinto del punto de la baseline de 7 días antes: mismo valor acá a propósito (previousHour === el de 7 días antes usado arriba), refleja la realidad de que ambos leen el mismo bucket.
      { propertyAlias: ALIAS, horaLocal: matureHour, eventName: 'purchase', count: 200, dataState: 'exact' as const, createdAt: new Date() },
    ]);
    await recalculateBaselines(mapping, ['purchase'], NOW);
  });

  it('KPI de "purchase": count actual, previousCount = conteo de hace 7 días, variación % correcta', async () => {
    const view = await buildPropertyHealthView(mapping, NOW);
    const purchase = view.events.find((e) => e.eventName === 'purchase')!;
    expect(view.dateHour).toBe(matureHour);
    expect(purchase.count).toBe(200);
    expect(purchase.previousCount).toBe(98);
    expect(purchase.variationPct).toBeCloseTo(((200 - 98) / 98) * 100, 5);
  });

  it('"purchase" muy por encima de la baseline (~100) → anomalousRise true, severidad growth', async () => {
    const view = await buildPropertyHealthView(mapping, NOW);
    const purchase = view.events.find((e) => e.eventName === 'purchase')!;
    expect(purchase.anomalousRise).toBe(true);
    expect(purchase.status).toBe('normal');
    expect(purchase.severity).toBe('growth');
  });

  it('previousCount = 0 (evento sin fila en el slot previo) → variationPct null, nunca división por cero', async () => {
    await db.insert(knowledgeEvents).values([
      { id: 'ke-views-nuevo', organizationId: ORG_ID, name: 'evento_sin_historia', description: 'x', protectionLevel: 'custom', createdAt: new Date() },
    ]);
    await db.insert(ga4MetricsHourly).values({
      propertyAlias: ALIAS,
      horaLocal: matureHour,
      eventName: 'evento_sin_historia',
      count: 10,
      dataState: 'exact' as const,
      createdAt: new Date(),
    });
    const view = await buildPropertyHealthView(mapping, NOW);
    const nuevo = view.events.find((e) => e.eventName === 'evento_sin_historia')!;
    expect(nuevo.previousCount).toBe(0);
    expect(nuevo.variationPct).toBeNull();
  });

  it('linkState/collectorStale reflejan el mapeo — no se mezclan con el estado por evento (9.6)', async () => {
    const view = await buildPropertyHealthView(mapping, NOW);
    expect(view.linkState).toBe('active');
    expect(view.collectorStale).toBe(false); // lastCollectedAt === NOW
  });

  it('sin `lastCollectedAt` (collector nunca corrió) → collectorStale true aunque linkState sea active', async () => {
    const neverCollected: Ga4PropertyMapping = { ...mapping, lastCollectedAt: null };
    const view = await buildPropertyHealthView(neverCollected, NOW);
    expect(view.collectorStale).toBe(true);
    expect(view.linkState).toBe('active');
  });

  it('buildGa4Overview resume conteos por severidad para una lista de mapeos', async () => {
    const overview = await buildGa4Overview([mapping], NOW);
    expect(overview).toHaveLength(1);
    expect(overview[0]!.propertyAlias).toBe(ALIAS);
    expect(overview[0]!.growthCount).toBeGreaterThanOrEqual(1); // "purchase" en growth
    expect(overview[0]!.criticalCount).toBe(0);
  });

  it('buildEventTrendSeries devuelve la serie horaria de "purchase" ordenada, acotada a las últimas N horas maduras', async () => {
    const series = await buildEventTrendSeries(mapping, 'purchase', NOW, 200); // ventana amplia, cubre las filas sembradas de semanas atrás igual
    expect(series.length).toBeGreaterThan(0);
    expect(series[series.length - 1]!.dateHour).toBe(matureHour);
    expect(series[series.length - 1]!.count).toBe(200);
    // Ordenada ascendente por dateHour.
    for (let i = 1; i < series.length; i++) {
      expect(series[i]!.dateHour >= series[i - 1]!.dateHour).toBe(true);
    }
  });

  it('buildEventTrendSeries para un evento sin ninguna fila en la ventana devuelve []', async () => {
    const series = await buildEventTrendSeries(mapping, 'evento_totalmente_desconocido', NOW, 48);
    expect(series).toEqual([]);
  });
});
