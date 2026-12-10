/**
 * Filtro SSRF con Chromium REAL: redirecciones y navegaciones que inicia la
 * propia página, que no pasan por ningún `page.goto` nuestro (y que
 * `context.route` de Playwright no ve en el caso de las redirecciones).
 *
 * Dos servidores locales: `public.test` hace de sitio público (la guarda se
 * simula SOLO para ese nombre) y `127.0.0.1` hace de servicio interno, que no
 * debe recibir ni un request. Sin salida a internet.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ sdkUrl: '' }));

vi.mock('../src/config/app.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config/app.js')>()),
  get TRACKING_SDK_URL() {
    return state.sdkUrl;
  },
}));

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/ssrf-guard.js')>();
  return {
    ...real,
    assertPublicHttpUrl: async (url: string) => {
      if (url.startsWith('http://public.test:')) return;
      await real.assertPublicHttpUrl(url);
    },
    resolvePublicAddresses: async (hostname: string) =>
      hostname === 'public.test' ? [{ address: '127.0.0.1', family: 4 }] : real.resolvePublicAddresses(hostname),
  };
});

import {
  closeAllQaSessions,
  findElement,
  getSessionNetworkCalls,
  runEventConfigPreview,
  runQaSuite,
  type BrowserLauncher,
} from '../src/browser/runner.js';

const launcher: BrowserLauncher = () =>
  chromium.launch({ headless: true, args: ['--host-resolver-rules=MAP public.test 127.0.0.1'] });

let publicServer: Server;
let privateServer: Server;
let publicOrigin: string;
let privateOrigin: string;
let privateHits: string[] = [];

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

beforeAll(async () => {
  privateServer = createServer((req, res) => {
    privateHits.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<button>Secreto interno</button>');
  });
  publicServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://public.test');
    const to = url.searchParams.get('to') ?? '';
    if (url.pathname === '/redirect') {
      res.writeHead(302, { location: to });
      res.end();
      return;
    }
    if (url.pathname === '/sdk.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('window.tracker={_events:{},registerEvent(c){this._events[c.id]=c}};');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (url.pathname === '/js-redirect') {
      res.end(`<script>location.href=${JSON.stringify(to)}</script>`);
      return;
    }
    if (url.pathname === '/subresources') {
      res.end(
        `<button>Cotizar</button><iframe src="${to}iframe"></iframe><img src="${to}img">` +
          `<script>fetch('${to}fetch',{mode:'no-cors'}).catch(()=>{});new WebSocket('${to.replace('http', 'ws')}ws')</script>`
      );
      return;
    }
    res.end(`<button>Cotizar</button><a id="link" href="${to}">Ir</a>`);
  });
  publicOrigin = `http://public.test:${await listen(publicServer)}`;
  privateOrigin = `http://127.0.0.1:${await listen(privateServer)}`;
  state.sdkUrl = `${publicOrigin}/sdk.js`;
});

beforeEach(() => {
  privateHits = [];
  vi.stubEnv('QA_NAV_DELAY_MS', '0');
  vi.stubEnv('QA_TRACKING_GRACE_MS', '0');
  vi.stubEnv('QA_TARGET_TIMEOUT_MS', '2000');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAllQaSessions();
});

afterAll(() => {
  publicServer.closeAllConnections();
  privateServer.closeAllConnections();
  publicServer.close();
  privateServer.close();
});

const redirectTo = (target: string) => `${publicOrigin}/redirect?to=${encodeURIComponent(target)}`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 1000));
const eventConfig = { id: 'evt-1', name: 'test click', trigger: 'click', selector: '#link' };

describe('navegación del modelo con Chromium real', () => {
  it('una página pública carga con normalidad', async () => {
    const result = await findElement(`${publicOrigin}/`, 'Cotizar', 'single', launcher);

    expect(result.exactMatch?.visibleText).toBe('Cotizar');
    expect(getSessionNetworkCalls(result.sessionId, 'public.test').length).toBeGreaterThan(0);
  });

  // `ws://` y `https://` salen por un túnel `CONNECT`: el permitido tiene que llegar.
  it('el túnel hacia un destino público funciona', async () => {
    const upgrades: string[] = [];
    publicServer.on('upgrade', (req, socket) => {
      upgrades.push(req.url ?? '');
      socket.destroy();
    });

    await findElement(
      `${publicOrigin}/subresources?to=${encodeURIComponent(`${publicOrigin}/`)}`,
      'Cotizar',
      'single',
      launcher
    );
    await settle();

    expect(upgrades).toContain('/ws');
  });

  it('findElement no sigue una redirección a un servicio local', async () => {
    await expect(
      findElement(redirectTo(`${privateOrigin}/secreto`), 'Secreto', 'single', launcher)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(privateHits).toEqual([]);
  });

  it('una redirección a localhost por HTTPS tampoco pasa', async () => {
    const target = privateOrigin.replace('http://127.0.0.1', 'https://localhost');

    await expect(findElement(redirectTo(`${target}/x`), 'x', 'single', launcher)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(privateHits).toEqual([]);
  });

  it('una redirección a file:// no se sigue', async () => {
    await expect(
      findElement(redirectTo('file:///C:/Windows/win.ini'), 'x', 'single', launcher)
    ).rejects.toThrow();
  });

  it('un goto de interactions en el preview no sigue la redirección', async () => {
    const result = await runEventConfigPreview(
      {
        baseUrl: `${publicOrigin}/`,
        eventConfig,
        interactions: [{ type: 'goto', url: redirectTo(`${privateOrigin}/secreto`) }],
        expectedEvent: 'x',
      },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('privada');
    expect(privateHits).toEqual([]);
  });

  it('runQaSuite no sigue una redirección desde el baseUrl', async () => {
    const [result] = await runQaSuite(
      {
        baseUrl: redirectTo(`${privateOrigin}/secreto`),
        authorizationCode: 'a',
        environmentId: '1',
        items: [{ itemId: 'item-1', expectedEvent: 'x', interactions: [] }],
      },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('privada');
    expect(privateHits).toEqual([]);
  });

  it('una redirección por JavaScript de la página no llega al servicio local', async () => {
    await findElement(
      `${publicOrigin}/js-redirect?to=${encodeURIComponent(`${privateOrigin}/js`)}`,
      'x',
      'single',
      launcher
    ).catch(() => {});
    await settle();

    expect(privateHits).toEqual([]);
  });

  it('un click sobre un link a un servicio local no llega', async () => {
    await runEventConfigPreview(
      {
        baseUrl: `${publicOrigin}/?to=${encodeURIComponent(`${privateOrigin}/click`)}`,
        eventConfig,
        interactions: [{ type: 'click', selector: '#link' }],
        expectedEvent: 'x',
      },
      launcher
    );
    await settle();

    expect(privateHits).toEqual([]);
  });

  it('iframes, imágenes, fetch y WebSocket a un servicio local tampoco llegan', async () => {
    privateServer.on('upgrade', (req, socket) => {
      privateHits.push(req.url ?? '');
      socket.destroy();
    });

    await findElement(
      `${publicOrigin}/subresources?to=${encodeURIComponent(`${privateOrigin}/`)}`,
      'Cotizar',
      'single',
      launcher
    );
    await settle();

    expect(privateHits).toEqual([]);
  });
});
