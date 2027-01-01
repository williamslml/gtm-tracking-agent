/** El SDK del plugin es opcional: no se instala sin la persona ni encima de uno que ya existe. */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/site-sdk.js', () => ({ detectSiteSdk: vi.fn() }));

import { detectSiteSdk, type SiteSdk } from '../src/browser/site-sdk.js';
import { setSdkReleaseForTests } from '../src/config/sdk-release.js';
import { updateProperty } from '../src/gtm/client.js';
import { setContainerRole } from '../src/gtm/container-roles.js';
import { installTrackingSdkWithConsent, lookForSiteSdk } from '../src/qa/site-sdk.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const ALIAS = 'sitio';
const BYTES = 'contenido-del-sdk';
const detect = vi.mocked(detectSiteSdk);
const site = (extra: Partial<SiteSdk> = {}): SiteSdk => ({
  state: 'none',
  version: null,
  url: null,
  dataLayerEvents: [],
  ...extra,
});
let container: FakeContainer;
let ask: ReturnType<typeof vi.fn<(question: { message: string; confirm?: string }) => Promise<unknown>>>;

beforeEach(async () => {
  vi.clearAllMocks();
  fakeGtm.reset();
  setSdkReleaseForTests({
    repository: 'prueba/sdk',
    commit: 'a'.repeat(40),
    version: '2.0.0',
    file: 'tracking-sdk.min.js',
    integrity: `sha384-${createHash('sha384').update(BYTES).digest('base64')}`,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(BYTES))
  );
  container = await registerTestProperty(ALIAS);
  await updateProperty(ALIAS, { baseUrl: 'https://tienda.example/' });
  await setContainerRole(ALIAS, { roles: ['builder'] }, 'persona@ejemplo.com');
  detect.mockResolvedValue(site());
  ask = vi.fn(async () => ({ note: '' }));
});
afterEach(() => {
  setSdkReleaseForTests(null);
  vi.unstubAllGlobals();
});

const install = () => installTrackingSdkWithConsent(ALIAS, container.workspace().workspaceId, { ask });

it('instala solo después de que la persona confirma, y repetirlo no vuelve a preguntar', async () => {
  expect(await install()).toMatchObject({ state: 'current', changed: true });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0]![0].message).toMatch(/Es opcional/);
  expect(await install()).toMatchObject({ changed: false });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(detect).toHaveBeenCalledTimes(1);
});

it('si lo publicado ya lo carga, lo dice en vez de afirmar que miró el sitio', async () => {
  await install();
  container.publishWorkspace();
  container.workspace().tag.length = 0;
  ask.mockClear();
  detect.mockClear();
  await install();
  expect(detect).not.toHaveBeenCalled();
  expect(ask.mock.calls[0]![0].message).toMatch(/La versión publicada ya lo carga/);
  expect(ask.mock.calls[0]![0].message).not.toMatch(/No se encontró/);
});

it('si la persona no confirma no escribe nada', async () => {
  ask.mockRejectedValue(new Error('no confirmado'));
  await expect(install()).rejects.toThrow(/no confirmado/);
  expect(container.workspace().tag).toEqual([]);
  expect(fakeGtm.writes()).toEqual([]);
});

it.each<[string, SiteSdk, RegExp]>([
  [
    'el mismo SDK',
    site({ state: 'same-sdk', version: '1.4.0', url: 'https://tienda.example/js/tracking-sdk.js' }),
    /ya carga este SDK, versión 1\.4\.0,.*tienda\.example/,
  ],
  ['otra herramienta con el mismo nombre', site({ state: 'name-taken' }), /window\.tracker/],
])('no instala ni pregunta si el sitio ya tiene %s', async (_name, found, message) => {
  detect.mockResolvedValue(found);
  await expect(install()).rejects.toThrow(message);
  expect(ask).not.toHaveBeenCalled();
  expect(fakeGtm.writes()).toEqual([]);
});

it('si no se pudo mirar el sitio, la persona lo ve en la pregunta', async () => {
  detect.mockRejectedValue(new Error('detalle interno'));
  await install();
  expect(ask.mock.calls[0]![0].message).toMatch(/No se pudo revisar si el sitio ya tiene uno/);
  expect(ask.mock.calls[0]![0].message).not.toContain('detalle interno');
  await updateProperty(ALIAS, { baseUrl: '' });
  expect(await lookForSiteSdk(ALIAS)).toEqual({ site: null, siteNotChecked: 'Falta la dirección del sitio.' });
});

it('en un contenedor que no lleva SDK no pregunta', async () => {
  await setContainerRole(ALIAS, { roles: ['tracking'] }, 'persona@ejemplo.com');
  await expect(install()).rejects.toThrow(/no lleva el SDK/);
  expect(ask).not.toHaveBeenCalled();
});
