/**
 * Filtro SSRF de las navegaciones que decide el modelo (ver lib/ssrf-guard.ts).
 * Usa la guarda REAL con IPs literales (sin DNS ni red) y un navegador falso:
 * acá se prueba que `page.goto` nunca llega a recibir una URL prohibida.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/browser/datalayer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/datalayer.js')>()),
  waitForDataLayerEvent: vi.fn().mockResolvedValue(undefined),
  readDataLayer: vi.fn().mockResolvedValue([{ event: 'generate_lead' }]),
}));

import {
  findElement,
  resetSessionsForTests,
  runEventConfigPreview,
  runPairedQaSuite,
  runQaSuite,
} from '../src/browser/runner.js';
import type { Browser } from 'playwright';
import { newGuardedContext } from '../src/browser/navigation-guard.js';
import { assertPublicHttpUrl } from '../src/lib/ssrf-guard.js';
import { redirectWatch } from './helpers/browser.js';

const PUBLIC_URL = 'http://8.8.8.8/';
const FORBIDDEN = [
  'http://127.0.0.1:8080/admin',
  'http://192.168.0.1/',
  'http://169.254.169.254/latest/meta-data',
  'http://[::1]:3000/',
  'file:///C:/Windows/win.ini',
  'data:text/html,hola',
];

function fakeBrowser() {
  const page = {
    on: vi.fn(),
    goto: vi.fn().mockResolvedValue(undefined),
    click: vi.fn().mockResolvedValue(undefined),
    addScriptTag: vi.fn().mockResolvedValue(undefined),
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValue([]),
    getByRole: vi.fn().mockReturnValue({ all: vi.fn().mockResolvedValue([]) }),
    viewportSize: vi.fn().mockReturnValue({ width: 1280, height: 720 }),
  };
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
    route: vi.fn().mockResolvedValue(undefined),
    ...redirectWatch(),
    addInitScript: vi.fn().mockResolvedValue(undefined),
    exposeBinding: vi.fn(),
  };
  const browser = { newContext: vi.fn().mockResolvedValue(context), close: vi.fn().mockResolvedValue(undefined) };
  return { page, launcher: vi.fn().mockResolvedValue(browser) };
}

const eventConfig = { id: 'evt-1', name: 'test click', trigger: 'click', selector: '#btn' };
const qaItem = (interactions: Array<{ type: 'goto'; url: string }>) => ({
  itemId: 'item-1',
  expectedEvent: 'generate_lead',
  interactions,
});

afterEach(() => {
  resetSessionsForTests();
  vi.clearAllMocks();
});

describe.each(FORBIDDEN)('navegación prohibida: %s', (url) => {
  it('findElement la rechaza sin abrir el navegador', async () => {
    const { page, launcher } = fakeBrowser();

    await expect(findElement(url, 'botón', 'single', launcher)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(launcher).not.toHaveBeenCalled();
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('un goto de interactions en el preview no navega', async () => {
    const { page, launcher } = fakeBrowser();

    const result = await runEventConfigPreview(
      { baseUrl: PUBLIC_URL, eventConfig, interactions: [{ type: 'goto', url }], expectedEvent: 'generate_lead' },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(page.goto.mock.calls).toEqual([[PUBLIC_URL]]);
  });

  it('el baseUrl de runQaSuite no navega', async () => {
    const { page, launcher } = fakeBrowser();

    const [result] = await runQaSuite(
      { baseUrl: url, authorizationCode: 'a', environmentId: '1', items: [qaItem([])] },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('un goto de interactions en runQaSuite no navega', async () => {
    const { page, launcher } = fakeBrowser();

    const [result] = await runQaSuite(
      {
        baseUrl: PUBLIC_URL,
        authorizationCode: 'a',
        environmentId: '1',
        items: [qaItem([{ type: 'goto', url }])],
      },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(page.goto.mock.calls.every(([visited]) => visited === PUBLIC_URL)).toBe(true);
  });

  it('runPairedQaSuite no navega ni por baseUrl ni por interactions', async () => {
    for (const [baseUrl, interactions] of [
      [url, []],
      [PUBLIC_URL, [{ type: 'goto' as const, url }]],
    ] as const) {
      const { page, launcher } = fakeBrowser();

      const [emitter, receiver] = await runPairedQaSuite(
        {
          baseUrl,
          containerConfigs: {},
          emitter: qaItem([...interactions]),
          receiver: { ...qaItem([]), itemId: 'item-2' },
        },
        launcher
      );

      expect(emitter.passed).toBe(false);
      expect(receiver.passed).toBe(false);
      expect(page.goto.mock.calls.every(([visited]) => visited === PUBLIC_URL)).toBe(true);
    }
  });
});

describe('assertPublicHttpUrl con IPv6 que esconde una dirección privada', () => {
  // `new URL` reescribe `[::ffff:127.0.0.1]` como `[::ffff:7f00:1]`.
  it.each([
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[0:0:0:0:0:ffff:7f00:1]/',
    'http://[::127.0.0.1]/',
    'http://[fec0::1]/',
  ])('rechaza %s', async (url) => {
    await expect(assertPublicHttpUrl(url)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it.each(['http://[2606:4700:4700::1111]/', 'http://[::ffff:8.8.8.8]/'])('admite %s', async (url) => {
    await expect(assertPublicHttpUrl(url)).resolves.toBeUndefined();
  });
});

it('todo contexto sale por el proxy, también hacia el propio equipo, y sin service workers', async () => {
  const newContext = vi.fn(async (_options: object) => ({ on: vi.fn() }));
  await newGuardedContext({ newContext } as unknown as Browser, { locale: 'es' });
  expect(newContext).toHaveBeenCalledWith({
    locale: 'es',
    proxy: { server: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), bypass: '<-loopback>' },
    serviceWorkers: 'block',
  });
});
