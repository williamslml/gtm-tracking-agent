/** Duplicados que llegan tarde y receptores que solo envían a una plataforma. Con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'www.googletagmanager.com', 'analytics.tiktok.com']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { closeAllQaSessions, runPairedQaSuite, runQaSuite } from '../src/browser/runner.js';
import type { QaSuiteItem } from '../src/browser/types.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser, type LocalServer } from './helpers/browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

const shared = sharedBrowser();
let site: LocalServer;
const environment = { authorizationCode: 'a', environmentId: '1' };

beforeAll(async () => {
  site = await localServer((request, response) => {
    if (request.url!.startsWith('/gtm.js'))
      return void response.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    const pixel = `http://analytics.tiktok.com:${site.port}/api/v2/pixel`;
    response.writeHead(200, { 'content-type': 'text/html' })
      .end(`<script src="http://www.googletagmanager.com:${site.port}/gtm.js?id=GTM-PRUEBA1"></script>
      <button id="cta">Ir</button><button id="uno">Uno</button><script>
      window.dataLayer = [];
      const send = () => {
        dataLayer.push({ event: 'clic' });
        const body = JSON.stringify({ event: 'Contact', context: { pixel: { code: 'ABCDEFGHIJ1234567890' } } });
        fetch('${pixel}', { method: 'POST', mode: 'no-cors', body }).catch(() => {});
      };
      document.getElementById('uno').onclick = send;
      document.getElementById('cta').onclick = () => { send(); setTimeout(send, 400); };</script>`);
  });
});
beforeEach(() => {
  vi.stubEnv('QA_TARGET_TIMEOUT_MS', '2500');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '800');
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
  await shared.close();
  site.close();
});

const tap = (selector: string) => [{ type: 'click' as const, selector }];
const contact = { expectedEvent: '', platformExpectations: [{ platform: 'tiktok' as const, event: 'Contact' }] };
const baseUrl = () => `http://public.test:${site.port}/`;
const pair = (emitter: Partial<QaSuiteItem>, receiver: Partial<QaSuiteItem>) =>
  runPairedQaSuite(
    {
      baseUrl: baseUrl(),
      containerConfigs: { 'GTM-PRUEBA1': environment },
      emitter: { itemId: 'a', expectedEvent: 'clic', interactions: tap('#uno'), ...emitter },
      receiver: { itemId: 'b', expectedEvent: 'clic', interactions: [], ...receiver },
    },
    shared.launcher
  );

it.each([
  ['en la capa de datos', { expectedEvent: 'clic' }],
  ['en el envío a la plataforma', contact],
])('un duplicado que llega un momento después no pasa: %s', async (_name, expected) => {
  const check = async (selector: string) => {
    const item = { itemId: 'a', interactions: tap(selector), expectHits: 1, ...expected };
    return (await runQaSuite({ baseUrl: baseUrl(), ...environment, items: [item] }, shared.launcher))[0]!;
  };
  expect(await check('#uno')).toMatchObject({ passed: true, hitCount: 1 });
  const repeated = await check('#cta');
  expect(repeated.passed).toBe(false);
  expect(repeated.error).toMatch(/se esperaban 1 .*(llegaron|salieron) 2/i);
});

it('tampoco en un evento que usa dos propiedades', async () => {
  const [emitter] = await pair({ interactions: tap('#cta'), expectHits: 1 }, {});
  expect(emitter.passed).toBe(false);
  expect(emitter.error).toContain('llegaron 2');
});

it('el que recibe y solo envía a una plataforma se aprueba por su envío', async () => {
  const [, good] = await pair({}, contact);
  expect(good.error).toBeUndefined();
  expect(good.passed).toBe(true);
  const [, wrong] = await pair({}, { ...contact, platformExpectations: [{ platform: 'tiktok', event: 'Lead' }] });
  expect(wrong.passed).toBe(false);
  const [, nothing] = await pair({}, { expectedEvent: '' });
  expect(nothing.error).toMatch(/^La prueba no tiene nada que validar/);
});
