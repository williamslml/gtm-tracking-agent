/** Reconocer un SDK que el sitio ya trae por su cuenta, con un navegador real. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { bundledSdkSource } from '../src/browser/bundled-sdk.js';
import { detectSiteSdk } from '../src/browser/site-sdk.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
const sdk = bundledSdkSource();
const version = /__trackingSdkVersion\s*=\s*['"]([^'"]+)['"]/.exec(sdk)![1]!;
let site: LocalServer;
let head = '';

beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.url === '/js/tracking-sdk.js')
      return void response.writeHead(200, { 'content-type': 'application/javascript' }).end(sdk);
    response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><head>${head}</head><body></body>`);
  });
});
afterAll(async () => {
  await shared.close();
  site.close();
});

const detect = (html: string) => {
  head = html;
  return detectSiteSdk(`http://public.test:${site.port}/`, { launchBrowser: shared.launcher });
};

it('reconoce el mismo SDK como archivo del sitio o dentro de su propio código', async () => {
  expect(await detect('<script src="/js/tracking-sdk.js"></script>')).toMatchObject({
    state: 'same-sdk',
    version,
    url: `http://public.test:${site.port}/js/tracking-sdk.js`,
  });
  expect(await detect(`<script>${sdk.replaceAll('</script', '<\\/script')}</script>`)).toMatchObject({
    state: 'same-sdk',
    version,
    url: null,
  });
  expect(shared.openLaunches()).toBe(0);
});

it('avisa si otra herramienta ya usa window.tracker', async () => {
  expect(await detect('<script>window.tracker={send(){}}</script>')).toMatchObject({
    state: 'name-taken',
    version: null,
  });
});

it('sin este SDK muestra los eventos que el sitio envía solo, sin los de GTM ni repetidos', async () => {
  const layer =
    "<script>window.dataLayer=[{event:'gtm.js'},{event:'login_ok'},{event:'login_ok'},{user:1},null,{event:3}]</script>";
  expect(await detect(layer)).toEqual({ state: 'none', version: null, url: null, dataLayerEvents: ['login_ok'] });
});
