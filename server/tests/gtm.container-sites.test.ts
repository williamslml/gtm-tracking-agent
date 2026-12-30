/** En qué webs están los contenedores que la persona dijo que son del cliente, antes de registrarlos. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { linkGa4, setGa4ApiForTests } from '../src/ga4/report.js';
import { setClientScope } from '../src/gtm/client-context.js';
import { findContainerSites } from '../src/gtm/container-sites.js';
import { listProperties } from '../src/gtm/property-registry.js';
import { googleSync } from '../src/stape/sync.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { ga4Event } from './helpers/release.js';

let ga4Rows: Record<string, Array<[string, string, number]>>;
let reports: string[];

beforeEach(() => {
  fakeGtm.reset();
  ga4Rows = {};
  reports = [];
  setGa4ApiForTests({
    listAccountSummaries: async () => [],
    getProperty: async () => ({ timeZone: 'UTC' }),
    runReport: async ({ propertyId, dimensions }) => {
      reports.push(propertyId);
      const rows = ga4Rows[propertyId] ?? [];
      return {
        rowCount: rows.length,
        dimensionHeaders: dimensions.map((name) => ({ name })),
        rows: rows.map(([host, name, count]) => ({
          dimensionValues: [{ value: host }, { value: name }],
          metricValues: [{ value: String(count) }],
        })),
      };
    },
  });
  const snapshot = async () => ({
    syncedAt: '2026-12-28T00:00:00.000Z',
    gtm: [
      {
        accountId: '100',
        name: 'Agencia',
        containers: fakeGtm.containers.map(({ containerId, publicId, name }) => ({ containerId, publicId, name })),
      },
    ],
    ga4: [{ accountId: '9', name: 'Analytics', properties: [{ propertyId: '300000001', name: 'Tienda GA4' }] }],
  });
  vi.spyOn(googleSync, 'snapshot').mockImplementation(snapshot);
  vi.spyOn(googleSync, 'sync').mockImplementation(
    async () => ({ snapshot: await snapshot() }) as Awaited<ReturnType<typeof googleSync.sync>>
  );
});
afterEach(() => {
  setGa4ApiForTests(null);
  vi.restoreAllMocks();
});

/** Un contenedor de la conexión sin registrar, publicado. */
function unregistered(options: { host?: string; measurementId?: string } = {}): FakeContainer {
  const container = fakeGtm.addContainer({ accountId: '100', name: 'Web' });
  const trigger = container.addTrigger({
    name: 'En su web',
    type: 'pageview',
    ...(options.host
      ? {
          filter: [
            {
              type: 'equals',
              parameter: [
                { key: 'arg0', value: '{{Page Hostname}}' },
                { key: 'arg1', value: options.host },
              ],
            },
          ],
        }
      : {}),
  });
  const tag = ga4Event('a_b');
  if (options.measurementId)
    tag.parameter!.push({ type: 'template', key: 'measurementIdOverride', value: options.measurementId });
  container.addTag({ ...tag, name: 'GA4 - a_b', firingTriggerId: [trigger.triggerId!] });
  container.publishWorkspace();
  return container;
}
const ref = (container: FakeContainer) => ({ accountId: container.accountId, containerId: container.containerId });
const readContainers = () => [
  ...new Set(fakeGtm.calls.filter((call) => call.tool === 'gtm_version_read').map((call) => call.args.containerId)),
];

describe('las webs de contenedores sin registrar', () => {
  it('primero lo que muestra el contenedor; lee solo los indicados y no registra nada', async () => {
    const mine = unregistered({ host: 'tienda.com' });
    unregistered({ host: 'ajena.com' });
    const found = await findContainerSites('Cliente', [ref(mine)]);
    expect(found.containers).toMatchObject([
      { containerId: mine.containerId, source: 'container', hosts: ['tienda.com'] },
    ]);
    expect(readContainers()).toEqual([mine.containerId]);
    expect(reports).toEqual([]);
    expect(await listProperties()).toEqual([]);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si el contenedor no lo dice, los hosts de producción de la única GA4 indicada', async () => {
    const mine = unregistered({ measurementId: 'G-ABC1234' });
    ga4Rows['300000001'] = [
      ['tienda.com', 'a_b', 9],
      ['staging.tienda.com', 'a_b', 50],
      ['localhost', 'a_b', 3],
      ['ayuda.tienda.com', 'a_b', 1],
    ];
    const found = await findContainerSites('Cliente', [ref(mine)], ['300000001']);
    expect(found.containers).toMatchObject([
      { source: 'ga4', hosts: ['tienda.com', 'ayuda.tienda.com'], measurementIds: ['G-ABC1234'] },
    ]);
    expect(found.ga4).toEqual([
      { propertyId: '300000001', name: 'Tienda GA4', hosts: ['tienda.com', 'ayuda.tienda.com'] },
    ]);
  });

  it('con ID de medición distintos no reparte los hosts de GA4: quedan aparte', async () => {
    const one = unregistered({ measurementId: 'G-ABC1234' });
    const two = unregistered({ measurementId: 'G-XYZ9876' });
    ga4Rows['300000001'] = [['tienda.com', 'a_b', 9]];
    const found = await findContainerSites('Cliente', [ref(one), ref(two)], ['300000001']);
    expect(found.containers.map((item) => [item.source, item.hosts])).toEqual([
      ['missing', []],
      ['missing', []],
    ]);
    expect(found.ga4[0]!.hosts).toEqual(['tienda.com']);
  });

  it('no lee nada si un contenedor o una GA4 es de otro cliente, se descartó o no está en la conexión', async () => {
    const theirs = await registerTestProperty('ajena', { client: 'Otro', baseUrl: 'https://ajena.com' });
    await linkGa4('ajena', '300000002', null);
    await registerTestProperty('mia', { client: 'Cliente', baseUrl: 'https://tienda.com' });
    const discarded = unregistered();
    await setClientScope('Cliente', { discardContainers: [discarded.containerId], discardGa4: ['300000003'] });
    const mine = unregistered({ host: 'tienda.com' });
    fakeGtm.calls.length = 0;
    for (const [containers, ga4] of [
      [[ref(mine), ref(theirs)], []],
      [[ref(mine), ref(discarded)], []],
      [[ref(mine), { accountId: '100', containerId: '999999' }], []],
      [[ref(mine)], ['300000002']],
      [[ref(mine)], ['300000003']],
    ] as const) {
      await expect(findContainerSites('Cliente', containers, ga4)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(readContainers()).toEqual([]);
    expect(reports).toEqual([]);
  });
});
