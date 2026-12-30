/** Comprobación del SDK con un navegador real: carga, integridad, versión, origen, copias y CSP. */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'cdn.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { bundledSdkSource } from '../src/browser/bundled-sdk.js';
import { checkSdkInBrowser } from '../src/browser/sdk-check.js';
import { pendingBrowsers } from '../src/browser/sessions.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
const sdk = bundledSdkSource();
const version = /__trackingSdkVersion\s*=\s*['"]([^'"]+)['"]/.exec(sdk)![1]!;
const integrity = `sha384-${createHash('sha384').update(sdk).digest('base64')}`;
let cdn: LocalServer;
let site: LocalServer;
let url: string;
let page: { head: string; csp?: string };

beforeAll(async () => {
  cdn = await localServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' }).end(sdk);
  });
  site = await localServer((_request, response) => {
    response
      .writeHead(200, { 'content-type': 'text/html', ...(page.csp ? { 'content-security-policy': page.csp } : {}) })
      .end(`<!doctype html><head>${page.head}</head><body></body>`);
  });
  url = `http://cdn.test:${cdn.port}/npm/@prueba/sdk@${version}/tracking-sdk.min.js`;
});
beforeEach(() => {
  page = { head: '' };
});
afterAll(async () => {
  await shared.close();
  cdn.close();
  site.close();
});

const check = (expected: Partial<{ url: string; integrity: string; version: string }> = {}) =>
  checkSdkInBrowser(
    { baseUrl: `http://public.test:${site.port}/`, expected: { url, integrity, version, ...expected } },
    { launchBrowser: shared.launcher }
  );

it('pasa con el tag que instala el plugin y cierra el navegador', async () => {
  page.head = buildTrackingSdkTagHtml({ url, integrity });
  expect(await check()).toEqual({
    passed: true,
    problem: null,
    loadedVersion: version,
    detail: `SDK ${version} cargado una sola vez y con integridad.`,
  });
  expect(shared.openLaunches()).toBe(0);
  expect(pendingBrowsers.size).toBe(0);
});

it('detecta un archivo que no coincide con la integridad', async () => {
  const wrong = `sha384-${createHash('sha384').update('otro').digest('base64')}`;
  page.head = buildTrackingSdkTagHtml({ url, integrity: wrong });
  expect(await check({ integrity: wrong })).toMatchObject({ passed: false, problem: 'integrity', loadedVersion: null });
});

it('detecta una CSP que bloquea el origen', async () => {
  page = { head: buildTrackingSdkTagHtml({ url, integrity }), csp: "script-src 'self' 'unsafe-inline'" };
  expect(await check()).toMatchObject({ passed: false, problem: 'csp' });
});

it('detecta dos copias', async () => {
  page.head = `<script src="${url}" integrity="${integrity}" crossorigin></script><script src="http://cdn.test:${cdn.port}/otra/tracking-sdk.js"></script>`;
  expect(await check()).toMatchObject({ passed: false, problem: 'duplicated' });
});

it('detecta una carga sin integridad, de otro origen o de otra versión', async () => {
  page.head = `<script src="${url}"></script>`;
  expect(await check()).toMatchObject({ passed: false, problem: 'integrity', loadedVersion: version });
  page.head = `<script src="http://cdn.test:${cdn.port}/otro/tracking-sdk.js"></script>`;
  expect(await check()).toMatchObject({ passed: false, problem: 'source' });
  page.head = `<script src="${url}" integrity="${integrity}" crossorigin></script>`;
  expect(await check({ version: '99.0.0' })).toMatchObject({
    passed: false,
    problem: 'version',
    loadedVersion: version,
  });
});

it('informa que el tag no se activó', async () => {
  expect(await check()).toMatchObject({
    passed: false,
    problem: 'not-loaded',
    detail: expect.stringMatching(/no se activó/),
  });
});

it('no da por probada la versión nueva si el sitio carga GTM desde otra dirección', async () => {
  page.head = buildTrackingSdkTagHtml({ url, integrity });
  const config = {
    baseUrl: `http://public.test:${site.port}/`,
    expected: { url, integrity, version },
    environment: { authorizationCode: 'a', environmentId: '1', containerPublicId: 'GTM-PRUEBA' },
  };
  expect(await checkSdkInBrowser(config, { launchBrowser: shared.launcher })).toMatchObject({
    passed: false,
    detail: expect.stringContaining('no se probó la versión nueva'),
  });
});
