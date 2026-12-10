/**
 * apps/backend/src/ga4/evaluator.ts — Fase 2 (D4/D6/9.6). `evaluateEventHealth` es pura, sin DB. `recalculateBaselines`/
 * `evaluatePropertyHealth` usan la db real de test (sin mockear
 * `googleapis`: no llaman a GA4, solo leen `ga4_metrics_hourly`/
 * `knowledge_events`/`published_events_catalog`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { organization, gtmProperties, knowledgeEvents, ga4MetricsHourly } from '../src/db/schema.js';
import { evaluateEventHealth, recalculateBaselines, evaluatePropertyHealth } from '../src/ga4/evaluator.js';
import { latestMatureDateHour, dayOfWeekAndHourFromDateHour } from '../src/ga4/time.js';
import type { Ga4PropertyMapping } from '../src/ga4/property-mapping.js';

describe('evaluateEventHealth (pura)', () => {
  it('mediana 0: un conteo de 0 es normal, nunca caído (horas nocturnas o de poco volumen)', () => {
    expect(evaluateEventHealth(0, { median: 0, mad: 0, n: 3 })).toEqual({ status: 'normal', anomalousRise: false });
    expect(evaluateEventHealth(5, { median: 0, mad: 0, n: 3 }).anomalousRise).toBe(true);
  });

  it('sin baseline (nunca visto) → sin_datos, nunca caido', () => {
    expect(evaluateEventHealth(0, null)).toEqual({ status: 'sin_datos', anomalousRise: false });
  });

  it('baseline con menos de K=3 muestras (warm-up) → sin_datos aunque el conteo sea 0', () => {
    expect(evaluateEventHealth(0, { median: 100, mad: 10, n: 2 })).toEqual({ status: 'sin_datos', anomalousRise: false });
  });

  it('conteo dentro de rango normal → normal', () => {
    expect(evaluateEventHealth(100, { median: 100, mad: 10, n: 3 }).status).toBe('normal');
  });

  it('conteo por debajo de 1.5×MAD pero por encima de 3×MAD → degradado', () => {
    // mediana 100, MAD 10: degradado < 85, caido <= 70.
    expect(evaluateEventHealth(80, { median: 100, mad: 10, n: 3 }).status).toBe('degradado');
  });

  it('conteo 0 con mediana positiva → caido, sin importar el MAD', () => {
    expect(evaluateEventHealth(0, { median: 100, mad: 10, n: 3 }).status).toBe('caido');
  });

  it('conteo muy por debajo de la mediana (>3×MAD) → caido', () => {
    expect(evaluateEventHealth(50, { median: 100, mad: 10, n: 3 }).status).toBe('caido');
  });

  it('conteo por encima de mediana+1.5×MAD → anomalousRise, sigue normal si no es una caída', () => {
    const result = evaluateEventHealth(120, { median: 100, mad: 10, n: 3 });
    expect(result.anomalousRise).toBe(true);
    expect(result.status).toBe('normal');
  });

  it('MAD historico 0 (evento perfectamente estable) no dispara caido por cualquier variación mínima gracias al piso de MAD', () => {
    // mediana 10, MAD 0 → piso = max(0, 10*0.1, 0.01) = 1; degradado < 8.5, caido <= 5.5.
    expect(evaluateEventHealth(9, { median: 10, mad: 0, n: 3 }).status).toBe('normal');
    expect(evaluateEventHealth(5, { median: 10, mad: 0, n: 3 }).status).toBe('caido');
  });
});

describe('recalculateBaselines + evaluatePropertyHealth (db real, sin mock de googleapis)', () => {
  const ORG_ID = 'org-ga4-evaluator-test';
  const ALIAS = 'sitio-ga4-evaluator-test';
  const TZ = 'America/Lima';
  const NOW = new Date('2026-09-12T02:30:00Z'); // 2026-09-11 21:30 en America/Lima

  const mapping: Ga4PropertyMapping = {
    propertyAlias: ALIAS,
    organizationId: ORG_ID,
    ga4PropertyId: '999',
    measurementId: 'G-TEST123',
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

  const matureHour = latestMatureDateHour(NOW, TZ); // '2026091117'
  const { dayOfWeek, hour } = dayOfWeekAndHourFromDateHour(matureHour);

  /** El mismo (día-de-semana, hora) de `matureHour`, `weeksAgo` semanas atrás — `YYYYMMDDHH` armado a mano porque es puramente aritmético de calendario (7×semanas días exactos). */
  function sameSlotWeeksAgo(weeksAgo: number): string {
    const day = new Date(Date.UTC(Number(matureHour.slice(0, 4)), Number(matureHour.slice(4, 6)) - 1, Number(matureHour.slice(6, 8))));
    day.setUTCDate(day.getUTCDate() - weeksAgo * 7);
    const y = day.getUTCFullYear();
    const m = String(day.getUTCMonth() + 1).padStart(2, '0');
    const d = String(day.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}${matureHour.slice(8, 10)}`;
  }

  beforeAll(async () => {
    await db.insert(organization).values({ id: ORG_ID, name: 'Org GA4 evaluador', slug: ORG_ID, createdAt: new Date() });
    await db.insert(gtmProperties).values({
      alias: ALIAS,
      accountId: '111',
      containerId: '222',
      credentialsRef: 'service_account',
      organizationId: ORG_ID,
    });
    await db.insert(knowledgeEvents).values([
      {
        id: 'ke-purchase',
        organizationId: ORG_ID,
        name: 'purchase',
        description: 'Compra',
        protectionLevel: 'custom',
        createdAt: new Date(),
      },
      {
        id: 'ke-never-seen',
        organizationId: ORG_ID,
        name: 'evento_nunca_recolectado',
        description: 'Nunca tuvo datos',
        protectionLevel: 'custom',
        createdAt: new Date(),
      },
    ]);

    // 3 semanas de historial estable (~100 ± ruido chico) para "purchase" en el mismo slot (día-de-semana, hora) que matureHour — deja una baseline con n=3.
    const historicalCounts = [98, 100, 102];
    await db.insert(ga4MetricsHourly).values(
      historicalCounts.map((count, index) => ({
        propertyAlias: ALIAS,
        horaLocal: sameSlotWeeksAgo(index + 1),
        eventName: 'purchase',
        count,
        dataState: 'exact' as const,
        createdAt: new Date(),
      }))
    );
    // La hora actual (madura) de "purchase" — un valor bien por debajo de la baseline, para forzar "caido".
    await db.insert(ga4MetricsHourly).values({
      propertyAlias: ALIAS,
      horaLocal: matureHour,
      eventName: 'purchase',
      count: 5,
      dataState: 'exact' as const,
      createdAt: new Date(),
    });
  });

  it('recalculateBaselines calcula mediana/MAD/n=3 para "purchase" en (dayOfWeek, hour) de matureHour', async () => {
    await recalculateBaselines(mapping, ['purchase', 'evento_nunca_recolectado'], NOW);
    const health = await evaluatePropertyHealth(mapping, NOW);
    const purchase = health.find((h) => h.eventName === 'purchase')!;
    expect(purchase.baseline).toEqual({ median: 100, mad: 2, n: 3 });
  });

  it('"purchase" con conteo 5 vs. baseline ~100 → caido', async () => {
    const health = await evaluatePropertyHealth(mapping, NOW);
    const purchase = health.find((h) => h.eventName === 'purchase')!;
    expect(purchase.status).toBe('caido');
    expect(purchase.outOfSetByCapacity).toBe(false);
    expect(purchase.count).toBe(5);
  });

  it('"evento_nunca_recolectado" (sin ninguna fila histórica) queda sin_datos, warm-up — nunca caido', async () => {
    const health = await evaluatePropertyHealth(mapping, NOW);
    const neverSeen = health.find((h) => h.eventName === 'evento_nunca_recolectado')!;
    expect(neverSeen.status).toBe('sin_datos');
    expect(neverSeen.baseline).toBeNull();
  });

  it('`dayOfWeek`/`hour` derivados de matureHour coinciden con los guardados en la baseline (sanity del helper de test)', () => {
    expect(dayOfWeek).toBeGreaterThanOrEqual(0);
    expect(hour).toBe(Number(matureHour.slice(8, 10)));
  });
});
