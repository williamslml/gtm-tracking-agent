/** Monitoreo completo con GA4 simulado: qué es una caída y qué no se puede afirmar. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogRow } from '../src/catalog/query.js';
import { getProperty, registerProperty } from '../src/gtm/client.js';
import { evaluateSeries, eventTrend, monitorProperty } from '../src/ga4/monitor.js';
import {
  linkGa4,
  readEventBreakdown,
  readPropertyMetrics,
  requireGa4Link,
  runFullReport,
  setGa4ApiForTests,
} from '../src/ga4/report.js';
import type { Ga4Api, Ga4ReportRequest } from '../src/ga4/stape-client.js';
import { updatePropertyState } from '../src/store/state.js';
import { addDays, daysEndingAt } from '../src/ga4/time.js';

const link = { propertyAlias: 'sitio', ga4PropertyId: '30', timezone: 'UTC' };
const now = new Date('2026-09-15T12:00:00Z');
const LAST = '2026-09-13';
const YESTERDAY = '2026-09-14';
const TODAY = '2026-09-15';

type Rows = Array<[day: string, event: string, count: number]>;
const requests: Ga4ReportRequest[] = [];
function answer(rows: Rows, metadata: Record<string, unknown> = {}) {
  const api: Ga4Api = {
    listAccountSummaries: async () => [],
    getProperty: async () => ({ timeZone: 'America/Lima' }),
    runReport: async (request) => {
      requests.push(request);
      const { startDate, endDate } = request.dateRanges[0]!;
      const all = rows.filter(([day]) => day >= startDate && day <= endDate);
      const page = all.slice(request.offset ?? 0, (request.offset ?? 0) + (request.limit ?? all.length));
      return {
        dimensionHeaders: [{ name: 'date' }],
        rowCount: all.length,
        rows: page.map(([day, event, count]) => ({
          dimensionValues: [{ value: day.replaceAll('-', '') }, { value: event }],
          metricValues: [{ value: String(count) }],
        })),
        metadata,
      };
    },
  };
  setGa4ApiForTests(api);
}

/** Un conteo por día en los 60 días que terminan ayer. */
const daily = (event: string, count: number | ((day: string) => number), last = YESTERDAY): Rows =>
  daysEndingAt(last, 60).map((day) => [day, event, typeof count === 'number' ? count : count(day)]);
const row = (eventName: string, overrides: Partial<CatalogRow> = {}): CatalogRow => ({
  id: `sitio:${eventName}`,
  propertyAlias: 'sitio',
  tagId: eventName,
  eventName,
  tagName: `Tag ${eventName}`,
  tagType: 'gaawe',
  platform: 'GA4',
  triggerName: 'x',
  triggerType: null,
  triggerConditionDetail: null,
  detection: null,
  parameters: [],
  status: 'active',
  statusText: 'Activo',
  stateSince: null,
  paused: false,
  isLive: true,
  health: 'no_data',
  healthText: 'Sin datos',
  possibleFalseAlarm: false,
  correcting: false,
  validation: null,
  containerVersionId: '1',
  publishedAt: null,
  managed: true,
  expectedInGa4: true,
  qaItemId: null,
  configFingerprint: 'x',
  ...overrides,
});
const monitor = async (rows: Rows, events = ['compra'], options = {}) => {
  answer(rows);
  return monitorProperty(
    link,
    events.map((name) => row(name)),
    { now, ...options }
  );
};

beforeEach(() => void (requests.length = 0));
afterEach(() => setGa4ApiForTests(null));

describe('eventos elegidos', () => {
  it('revisa solo esos y dice cuáles ya no están publicados', async () => {
    const report = await monitor(
      [...daily('compra', 100), ...daily('scroll', 100, '2026-09-01')],
      ['compra', 'scroll'],
      { only: ['compra', 'retirado'] }
    );
    expect(report.events.map((event) => event.eventName)).toEqual(['compra']);
    expect(report.notPublished).toEqual(['retirado']);
  });

  it('si falta el único vigilado pero llegan otros publicados, no culpa a la propiedad de GA4', async () => {
    const report = await monitor(daily('scroll', 100), ['compra', 'scroll'], { only: ['compra'] });
    expect(report.events[0]).toMatchObject({ eventName: 'compra', count: 0 });
    expect(report.warnings).toEqual([]);
  });
});

describe('caídas', () => {
  it('un evento estable está correcto y sin variación', async () => {
    const report = await monitor(daily('compra', 100));
    expect(report.events[0]).toMatchObject({
      status: 'active',
      health: 'ok',
      ga4Health: 'ok',
      count: 700,
      previousCount: 700,
      variationPct: 0,
      since: null,
      lastSeen: LAST,
      earlySignal: null,
    });
    expect(report.period).toEqual({
      days: 7,
      startDate: '2026-09-07',
      endDate: LAST,
      previousStartDate: '2026-08-31',
      previousEndDate: '2026-09-06',
    });
    expect(report.warnings).toEqual([]);
  });

  it('una caída real dice desde cuándo', async () => {
    const report = await monitor(daily('compra', (day) => (day >= '2026-09-10' ? 0 : 100)));
    expect(report.events[0]).toMatchObject({
      health: 'failed',
      ga4Health: 'failed',
      since: '2026-09-10',
      lastSeen: '2026-09-09',
      count: 300,
    });
  });

  it('nota la caída del último día completo aunque el total de la semana se vea normal', async () => {
    const report = await monitor(daily('compra', (day) => (day === LAST ? 0 : 100)));
    expect(report.events[0]).toMatchObject({ ga4Health: 'failed', since: LAST });
  });

  it('una baja parcial queda degradada', async () => {
    const report = await monitor(daily('compra', (day) => (day >= '2026-09-07' ? 80 : 100)));
    expect(report.events[0]).toMatchObject({
      health: 'degraded',
      ga4Health: 'degraded',
      since: '2026-09-07',
      variationPct: -20,
    });
  });

  it('ayer y hoy en cero no son una caída: es una señal por confirmar', async () => {
    const rows = [...daily('compra', (day) => (day === YESTERDAY ? 0 : 100)), ...daily('page_view', 1000)];
    const [event] = (await monitor(rows)).events;
    expect(event).toMatchObject({ health: 'ok', ga4Health: 'ok', count: 700, since: null });
    expect(event!.earlySignal).toMatch(/Ayer no llegó/);
  });

  it('si ya había caído, no repite que ayer tampoco llegó', async () => {
    const rows = [...daily('compra', (day) => (day >= '2026-09-07' ? 0 : 100)), ...daily('page_view', 1000)];
    expect((await monitor(rows)).events[0]).toMatchObject({ ga4Health: 'failed', earlySignal: null });
  });

  it('si ayer no llegó nada de nada, GA4 aún no lo procesa: ni siquiera avisa', async () => {
    const report = await monitor([...daily('compra', 100, LAST), ...daily('page_view', 1000, LAST)]);
    expect(report.events[0]).toMatchObject({ ga4Health: 'ok', earlySignal: null });
    expect(report.processingNote).toContain(LAST);
  });

  it('no pide datos de hoy ni los cuenta', async () => {
    const report = await monitor([...daily('compra', 100), [TODAY, 'compra', 99_999]]);
    expect(requests[0]!.dateRanges[0]!.endDate).toBe(YESTERDAY);
    expect(report.events[0]!.count).toBe(700);
  });

  it('un evento de poco volumen con un día en cero sigue normal', async () => {
    const report = await monitor(daily('compra', (day) => (day === LAST ? 0 : 2)));
    expect(report.events[0]!.ga4Health).toBe('ok');
  });

  it('un evento nuevo no se compara con las semanas en que no existía', async () => {
    const report = await monitor(daily('compra', (day) => (day >= '2026-09-05' ? 100 : 0)));
    expect(report.events[0]).toMatchObject({
      health: 'ok',
      ga4Health: 'no_data',
      since: null,
      note: expect.stringMatching(/historial/),
    });
  });

  it('un evento nuevo que dejó de llegar del todo sí es una caída', async () => {
    const report = await monitor(daily('compra', (day) => (day >= '2026-09-01' && day <= '2026-09-05' ? 100 : 0)));
    expect(report.events[0]).toMatchObject({ ga4Health: 'failed', since: '2026-09-06' });
  });

  it.each([7, 14, 28] as const)('con %i días pide historial suficiente para la línea base', async (days) => {
    const start = daysEndingAt(YESTERDAY, 200);
    answer(start.map((day) => [day, 'compra', 100]));
    const report = await monitorProperty(link, [row('compra')], { now, days });
    expect(report.events[0]).toMatchObject({ ga4Health: 'ok', count: days * 100 });
  });
});

describe('el azar no es una caída', () => {
  /** Conteos de Poisson con semilla fija: el mismo resultado siempre. */
  function simulator(seed: number) {
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const poisson = (mean: number) => {
      if (mean > 60) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
      let k = -1;
      for (let p = 1; p > Math.exp(-mean); p *= random()) k++;
      return k;
    };
    const WEEK = [0.5, 1, 1.1, 1.1, 1, 0.9, 0.4];
    /** Porcentaje de series que quedan en cada salud. `keeps` es lo que sigue llegando en el período. */
    return (perDay: number, days: number, { weekly = false, keeps = 1 } = {}) => {
      const RUNS = 400;
      const total: Record<string, number> = { ok: 0, no_data: 0, degraded: 0, failed: 0 };
      for (let run = 0; run < RUNS; run++) {
        const list = daysEndingAt(LAST, days * 4 + 1);
        const series = list.map((day, i) => {
          const usual = perDay * (weekly ? WEEK[new Date(day).getUTCDay()]! * Math.max(0, 1 + 0.15 * normal()) : 1);
          return [day, poisson(usual * (i >= list.length - days ? keeps : 1))] as const;
        });
        total[evaluateSeries(new Map(series), LAST, days).health]! += 100 / RUNS;
      }
      return total;
    };
  }

  it.each([7, 28])('con %i días, un evento estable casi nunca sale fallido', (days) => {
    const simulate = simulator(1);
    for (const perDay of [0.5, 1, 3, 10, 20, 50, 200]) {
      expect(simulate(perDay, days).failed, `${perDay} por día`).toBeLessThan(1.5);
      expect(simulate(perDay, days, { weekly: true }).failed, `${perDay} por día, semanal`).toBeLessThan(2);
    }
  });

  it('una caída real se sigue viendo', () => {
    const simulate = simulator(2);
    for (const perDay of [10, 50]) {
      const result = simulate(perDay, 7, { weekly: true, keeps: 0.1 });
      expect(result.failed, `${perDay} por día`).toBeGreaterThan(97);
    }
    const half = simulate(10, 7, { weekly: true, keeps: 0.5 });
    expect(half.failed! + half.degraded!).toBeGreaterThan(90);
  });

  it('un solo día flojo no es una caída, y uno muy bajo solo la sugiere', async () => {
    const lastDay = (count: number) => monitor(daily('compra', (day) => (day === LAST ? count : 14)));
    expect((await lastDay(9)).events[0]).toMatchObject({ ga4Health: 'ok', since: null });
    expect((await lastDay(1)).events[0]).toMatchObject({ ga4Health: 'degraded', since: LAST });
  });

  it('uno que dejó de llegar hace semanas nunca queda correcto', async () => {
    const report = await monitor(daily('compra', (day) => (day <= '2026-08-20' ? 100 : 0)));
    expect(report.events[0]).toMatchObject({
      health: 'degraded',
      count: 0,
      since: '2026-08-21',
      lastSeen: '2026-08-20',
      note: expect.stringMatching(/hace varias semanas/),
    });
  });

  it('uno que casi no llega y no llegó queda sin datos, con el motivo', async () => {
    const report = await monitor(daily('compra', (day) => (['2026-08-20', '2026-08-28'].includes(day) ? 1 : 0)));
    expect(report.events[0]).toMatchObject({
      health: 'no_data',
      since: null,
      note: expect.stringMatching(/puede ser normal/),
    });
  });
});

describe('lo que no se puede afirmar', () => {
  it('un evento que nunca llegó queda sin datos, nunca correcto, y va antes que los normales', async () => {
    const report = await monitor(daily('compra', 100), ['compra', 'registro']);
    expect(report.events.map((event) => event.eventName)).toEqual(['registro', 'compra']);
    expect(report.events[0]).toMatchObject({
      health: 'no_data',
      ga4Health: 'no_data',
      count: 0,
      lastSeen: null,
      variationPct: null,
      note: expect.stringMatching(/No llegó ninguna vez/),
    });
  });

  it('uno que empezó a llegar ayer no figura como que nunca llegó', async () => {
    const report = await monitor([...daily('page_view', 100), [YESTERDAY, 'registro', 5]], ['registro']);
    expect(report.events[0]).toMatchObject({
      ga4Health: 'no_data',
      lastSeen: YESTERDAY,
      note: expect.stringMatching(/Empezó a llegar/),
    });
  });

  it('avisa del muestreo, de los eventos agrupados y de una propiedad vacía', async () => {
    answer(daily('compra', 100), { samplingMetadatas: [{ samplesReadCount: '1' }], dataLossFromOtherRow: true });
    const sampled = await monitorProperty(link, [row('compra')], { now });
    expect(sampled.warnings.join(' ')).toMatch(/muestra.*\(other\)/s);
    expect((await eventTrend(link, 'compra', { now })).sampled).toBe(true);
    expect((await monitor([])).warnings.join(' ')).toMatch(/no tiene ningún evento/);
  });

  it('avisa cuando GA4 ocultó filas con pocos usuarios, también en la tendencia', async () => {
    answer(daily('compra', 100), { subjectToThresholding: true });
    const report = await monitorProperty(link, [row('compra')], { now });
    expect(report.warnings.join(' ')).toMatch(/ocultó datos de pocos usuarios/);
    expect(await eventTrend(link, 'compra', { now })).toMatchObject({ thresholded: true, grouped: false });
  });

  it('una zona horaria mal escrita en la nota se explica', async () => {
    answer(daily('compra', 100));
    await expect(monitorProperty({ ...link, timezone: 'Lima' }, [row('compra')], { now })).rejects.toThrow(
      /«Lima» no es una zona horaria.*vincular GA4/
    );
  });

  it('si bajó toda la propiedad, lo dice', async () => {
    const drop = (day: string) => (day >= '2026-09-07' ? 20 : 100);
    const report = await monitor([...daily('compra', drop), ...daily('page_view', drop)]);
    expect(report.propertyVariationPct).toBe(-80);
    expect(report.warnings.join(' ')).toMatch(/conjunto de eventos/);
  });

  it('lo que va a otra plataforma o no tiene nombre fijo se lista aparte', async () => {
    answer(daily('compra', 100));
    const report = await monitorProperty(
      link,
      [
        row('Lead', { expectedInGa4: false, tagType: 'cvt_1' }),
        row('GA4 dinámico', { expectedInGa4: false }),
        row('viejo', { status: 'deleted', isLive: false }),
      ],
      { now }
    );
    expect(report.events).toEqual([]);
    expect(report.notInGa4.map((item) => item.reason)).toEqual([
      expect.stringMatching(/otra plataforma/),
      expect.stringMatching(/sale de una variable/),
    ]);
  });

  it('no revisa lo pausado ni lo que nunca se publicó, y dice cuál está en pausa', async () => {
    answer(daily('compra', 100));
    const report = await monitorProperty(
      link,
      [
        row('pausado', { status: 'paused', paused: true, isLive: false }),
        row('borrador', { status: 'pending', isLive: false, containerVersionId: '' }),
      ],
      { now, only: ['pausado', 'borrador'] }
    );
    expect(report.events).toEqual([]);
    expect(report.paused).toEqual(['pausado']);
    expect(report.notPublished).toEqual(['borrador']);
  });

  it('ordena por urgencia', async () => {
    const report = await monitor(
      [
        ...daily('normal', 100),
        ...daily('degradado', (day) => (day >= '2026-09-07' ? 80 : 100)),
        ...daily('caido', (day) => (day >= '2026-09-10' ? 0 : 100)),
      ],
      ['normal', 'nunca', 'degradado', 'caido']
    );
    expect(report.events.map((event) => event.eventName)).toEqual(['caido', 'nunca', 'degradado', 'normal']);
  });
});

describe('lectura de reportes', () => {
  it('reúne todas las páginas', async () => {
    const pages = [2, 1];
    const runReport = vi.fn(async () => ({
      rowCount: 3,
      rows: Array.from({ length: pages.shift() ?? 0 }, () => ({
        dimensionValues: [{ value: 'a' }],
        metricValues: [{ value: '1' }],
      })),
    }));
    setGa4ApiForTests({ runReport } as unknown as Ga4Api);
    expect((await runFullReport({ propertyId: '1', dateRanges: [], dimensions: [], metrics: [] })).rows).toHaveLength(
      3
    );
    expect(runReport.mock.calls.map(([request]: unknown[]) => (request as Ga4ReportRequest).offset)).toEqual([0, 2]);
  });

  it('sin rowCount sigue pidiendo hasta una página incompleta', async () => {
    const row = { dimensionValues: [{ value: 'a' }], metricValues: [{ value: '1' }] };
    const runReport = vi.fn(async ({ limit, offset }: Ga4ReportRequest) => ({
      rows: Array.from({ length: offset ? 3 : limit! }, () => row),
    }));
    setGa4ApiForTests({ runReport } as unknown as Ga4Api);
    const { rows } = await runFullReport({ propertyId: '1', dateRanges: [], dimensions: [], metrics: [] });
    expect(runReport).toHaveBeenCalledTimes(2);
    expect(rows).toHaveLength(runReport.mock.calls[0]![0].limit! + 3);
  });

  it('falla si falta una parte: a medias parecería una caída', async () => {
    let first = true;
    setGa4ApiForTests({
      runReport: async () => {
        const rows = first ? [{ dimensionValues: [], metricValues: [] }] : [];
        first = false;
        return { rowCount: 5, rows };
      },
    } as unknown as Ga4Api);
    await expect(monitorProperty(link, [row('compra')], { now })).rejects.toThrow(/incompleto/);
  });

  it('la tendencia trae todos los días, también los que están en cero', async () => {
    answer(daily('compra', (day) => (day === LAST ? 0 : 100)).filter(([, , count]) => count > 0));
    const trend = await eventTrend(link, 'compra', { now });
    expect(trend.daily).toHaveLength(14);
    expect(trend.daily.at(-1)).toEqual({ day: LAST, count: 0 });
    expect(trend.daily[0]).toEqual({ day: addDays(LAST, -13), count: 100 });
  });

  it('las métricas no suman usuarios activos de distintos días', async () => {
    setGa4ApiForTests({
      runReport: async () => ({
        rowCount: 1,
        rows: [{ metricValues: ['10', '20', '1.5', '2'].map((value) => ({ value })) }],
      }),
    } as unknown as Ga4Api);
    const metrics = await readPropertyMetrics(link, '2026-09-01', '2026-09-02');
    expect(metrics).toEqual({ activeUsers: 10, sessions: 20, totalRevenue: 1.5, keyEvents: 2 });
  });

  it('el desglose solo cuenta el evento pedido', async () => {
    setGa4ApiForTests({
      runReport: async () => ({
        rowCount: 2,
        rows: [
          ['compra', 'mobile'],
          ['compra_2', 'desktop'],
        ].map((values) => ({ dimensionValues: values.map((value) => ({ value })), metricValues: [{ value: '4' }] })),
      }),
    } as unknown as Ga4Api);
    expect((await readEventBreakdown(link, 'compra', LAST, LAST)).byDevice).toEqual([{ name: 'mobile', count: 4 }]);
  });
});

describe('vínculo con GA4', () => {
  beforeEach(() => registerProperty({ alias: 'sitio', client: 'Cliente', accountId: '10', containerId: '20' }));

  it('guarda la zona horaria que informa GA4', async () => {
    answer([]);
    await expect(requireGa4Link('sitio')).rejects.toMatchObject({ code: 'GA4_NOT_FOUND' });
    await linkGa4('sitio', '30', 'G-ABC1234');
    expect(await requireGa4Link('sitio')).toEqual({
      propertyAlias: 'sitio',
      ga4PropertyId: '30',
      timezone: 'America/Lima',
    });
  });

  it('sin zona horaria no vincula', async () => {
    setGa4ApiForTests({ getProperty: async () => ({}) } as unknown as Ga4Api);
    await expect(linkGa4('sitio', '30', null)).rejects.toThrow(/zona horaria/);
    expect((await getProperty('sitio')).ga4PropertyId).toBeNull();
  });
});

describe('estado que junta GA4, la prueba en el sitio y las correcciones', () => {
  const caida: Rows = daysEndingAt(LAST, 60).map((day) => [day, 'compra', day > addDays(LAST, -7) ? 2 : 100]);
  const validated = (outcome: 'passed' | 'failed', configFingerprint = 'x') =>
    updatePropertyState('sitio', (state) => {
      state.validations.compra = {
        outcome,
        reason: '',
        checkedVia: 'network',
        evidence: null,
        validatedAt: `${TODAY}T10:00:00.000Z`,
        configFingerprint,
      };
    });
  const statusNow = async () => {
    const { health, possibleFalseAlarm } = (await monitor(caida)).events[0]!;
    return { health, possibleFalseAlarm };
  };

  it('una baja con la prueba en verde después es una posible falsa alarma; con otra configuración no cuenta', async () => {
    expect((await statusNow()).possibleFalseAlarm).toBe(false);
    validated('passed');
    expect(await statusNow()).toEqual({ health: 'ok', possibleFalseAlarm: true });
    validated('passed', 'otra');
    expect((await statusNow()).health).not.toBe('ok');
  });

  it('sin ninguna llegada, la prueba en verde no lo da por correcto', async () => {
    validated('passed');
    const { events } = await monitor(daily('scroll', 100), ['compra', 'scroll']);
    expect(events.find((event) => event.eventName === 'compra')).toMatchObject({ count: 0, health: 'no_data' });
  });

  it('una prueba hecha de noche en América cuenta en el día de la propiedad, no en el de Londres', async () => {
    const at = (validatedAt: string) => {
      validated('passed');
      updatePropertyState('sitio', (state) => void (state.validations.compra!.validatedAt = validatedAt));
      answer(caida);
      return monitorProperty({ ...link, timezone: 'America/Lima' }, [row('compra')], { now });
    };
    // El 13 a las 21:00 en Lima: el mismo día de la caída, así que no la desmiente.
    expect((await at('2026-09-14T02:00:00.000Z')).events[0]).toMatchObject({
      health: 'failed',
      possibleFalseAlarm: false,
    });
    expect((await at('2026-09-14T05:00:00.000Z')).events[0]).toMatchObject({ health: 'ok', possibleFalseAlarm: true });
  });

  it('una corrección abierta se marca aparte y no cambia la salud', async () => {
    updatePropertyState(
      'sitio',
      (state) => void (state.corrections.compra = { startedAt: new Date().toISOString(), configFingerprint: 'x' })
    );
    expect((await monitor(caida)).events[0]).toMatchObject({ correcting: true, health: 'failed' });
  });

  it('si GA4 recibe datos y ninguno es de lo publicado, avisa que puede ser otra propiedad', async () => {
    const report = await monitor(daysEndingAt(LAST, 60).map((day) => [day, 'page_view', 500]));
    expect(report.warnings.join(' ')).toMatch(/no sea la propiedad de GA4 de este contenedor/);
  });
});
