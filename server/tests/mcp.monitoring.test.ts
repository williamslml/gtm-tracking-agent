/** Monitoreo desde la herramienta: todas las propiedades y vínculo con GA4. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { readFileSync, writeFileSync } from 'node:fs';
import { setGa4ApiForTests } from '../src/ga4/report.js';
import { getProperty } from '../src/gtm/client.js';
import { clientPath } from '../src/store/notes.js';
import { createServer } from '../src/mcp/server.js';
import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';

async function call(name: string, args: Record<string, unknown> = {}) {
  const client = new Client({ name: 'prueba', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().server.connect(a), client.connect(b)]);
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0]!.text;
  if (result.isError) throw new Error(text);
  return JSON.parse(text);
}

beforeEach(async () => {
  fakeGtm.reset();
  setGa4ApiForTests({
    listAccountSummaries: async () => [],
    getProperty: async () => ({ timeZone: 'America/Lima' }),
    runReport: async () => ({ dimensionHeaders: [{ name: 'date' }], rowCount: 0, rows: [], metadata: {} }),
  });
  const container = await registerTestProperty('con-ga4');
  container.addTag({
    name: 'GA4 compra',
    type: 'gaawe',
    firingTriggerId: ['2147479553'],
    parameter: [
      { type: 'template', key: 'eventName', value: 'compra' },
      { type: 'template', key: 'measurementIdOverride', value: 'G-ABCD1234' },
    ],
  });
  container.publishWorkspace();
  await registerTestProperty('sin-ga4');
});
afterEach(() => setGa4ApiForTests(null));
const watch = () =>
  call('gtm_set_monitored_events', { propertyAlias: 'con-ga4', add: [{ eventName: 'compra', reason: 'Ventas' }] });

it('sin eventos elegidos no revisa el catálogo entero: pide elegirlos', async () => {
  await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100200' });
  await expect(call('gtm_monitor_events', { propertyAlias: 'con-ga4' })).rejects.toThrow('monitoring.md');
  expect((await call('gtm_monitor_events')).notReviewed[0]).toMatchObject({
    propertyAlias: 'con-ga4',
    reason: expect.stringContaining('monitoring.md'),
  });
});

it('la lista solo admite eventos publicados y respeta lo que la persona edita a mano', async () => {
  const file = clientPath((await getProperty('con-ga4')).client, 'monitoring.md');
  await expect(
    call('gtm_set_monitored_events', { propertyAlias: 'con-ga4', add: [{ eventName: 'inventado' }] })
  ).rejects.toThrow('inventado');
  expect((await watch()).events).toEqual([{ eventName: 'compra', reason: 'Ventas' }]);
  // Una fila escrita a mano, sin comillas invertidas.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/(\| `compra` .*\n)/, '$1| lead | Contactos |\n'));
  expect(
    (await call('gtm_set_monitored_events', { propertyAlias: 'con-ga4', add: [{ eventName: 'compra' }] })).events
  ).toEqual([
    { eventName: 'compra', reason: 'Ventas' },
    { eventName: 'lead', reason: 'Contactos' },
  ]);
  expect(
    (await call('gtm_set_monitored_events', { propertyAlias: 'con-ga4', remove: ['compra', 'lead'] })).events
  ).toEqual([]);
  expect((await call('gtm_set_monitored_events', { propertyAlias: 'con-ga4' })).events).toEqual([]);
});

it('al vincular avisa si el contenedor envía a otro ID de medición', async () => {
  const other = await call('gtm_link_ga4', {
    propertyAlias: 'con-ga4',
    ga4PropertyId: '100200',
    measurementId: 'G-OTRO5678',
  });
  expect(other).toMatchObject({
    publishedMeasurementIds: ['G-ABCD1234'],
    warnings: [expect.stringContaining('G-ABCD1234')],
  });
  expect(
    (await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100200', measurementId: 'G-ABCD1234' }))
      .warnings
  ).toEqual([]);
});

it('admite otra GA4 en la misma propiedad sin cambiar la que se vigila', async () => {
  await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100200', measurementId: 'G-ABCD1234' });
  const extra = await call('gtm_link_ga4', {
    propertyAlias: 'con-ga4',
    ga4PropertyId: '100300',
    measurementId: 'G-EXTRA999',
    additional: true,
  });
  expect(extra).toMatchObject({
    ga4PropertyId: '100200',
    otherGa4: [{ propertyId: '100300', measurementId: 'G-EXTRA999' }],
  });
  await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100300', additional: true });
  expect((await getProperty('con-ga4')).otherGa4).toEqual([{ propertyId: '100300', measurementId: 'G-EXTRA999' }]);
  await call('gtm_unlink_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100300' });
  expect(await getProperty('con-ga4')).toMatchObject({ ga4PropertyId: '100200', otherGa4: [] });
});

it('la otra GA4 exige una principal', async () => {
  await expect(
    call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100300', additional: true })
  ).rejects.toThrow('principal');
});

it('sin propiedad resume todas y dice cuáles no pudo revisar', async () => {
  await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100200' });
  await watch();
  expect(await call('gtm_monitor_events')).toMatchObject({
    reviewed: [
      { propertyAlias: 'con-ga4', totalEvents: 1, needAttention: 1, attention: [{ eventName: 'compra', count: 0 }] },
    ],
    notReviewed: [{ propertyAlias: 'sin-ga4', reason: 'No tiene GA4 vinculado.' }],
  });
});

it('si falla una propiedad, el resumen lo dice y sigue', async () => {
  await call('gtm_link_ga4', { propertyAlias: 'con-ga4', ga4PropertyId: '100200' });
  await watch();
  fakeGtm.fail('gtm_version_read.live', '500', 5);
  const { reviewed, notReviewed } = await call('gtm_monitor_events');
  expect(reviewed).toEqual([]);
  expect(notReviewed).toHaveLength(2);
});
