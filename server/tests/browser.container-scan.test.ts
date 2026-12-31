/** Detección de contenedores por página (browser/container-scan.ts), con un navegador falso. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ssrf-guard.js', () => ({
  assertPublicHttpUrl: vi.fn(async (url: string) => {
    if (url.includes('127.0.0.1')) throw new Error('dirección privada');
  }),
  resolvePublicAddresses: vi.fn(),
}));

import {
  gtmIdFromRequestUrl,
  pickLinkedRoutes,
  platformIdsFromRequests,
  scanGtmContainers,
} from '../src/browser/container-scan.js';
import { withCancellableBrowser } from '../src/browser/cancellable.js';
import { closeAllQaSessions, pendingBrowsers } from '../src/browser/sessions.js';
import { redirectWatch } from './helpers/browser.js';

interface FakeSite {
  requests?: string[];
  onWindow?: string[];
  links?: string[];
  fails?: boolean;
  waitFor?: Promise<void>;
}

function fakeLauncher(sites: Record<string, FakeSite>) {
  const visited: string[] = [];
  const context = {
    ...redirectWatch(),
    addInitScript: vi.fn(async () => undefined),
    route: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    newPage: vi.fn(async () => {
      let site: FakeSite = {};
      const onRequest: Array<(request: unknown) => void> = [];
      let evaluated = 0;
      return {
        on: (event: string, handler: (request: unknown) => void) => {
          if (event === 'request') onRequest.push(handler);
        },
        goto: async (url: string) => {
          visited.push(url);
          site = sites[new URL(url).pathname] ?? {};
          await site.waitFor;
          if (site.fails) throw new Error('page.goto: Timeout\nCall log: detalle interno');
          for (const item of site.requests ?? []) {
            const request = {
              url: () => item,
              method: () => 'GET',
              postData: () => null,
              resourceType: () => 'image',
              isNavigationRequest: () => false,
            };
            for (const handler of onRequest) handler(request);
          }
        },
        off: () => undefined,
        waitForLoadState: async () => undefined,
        evaluate: async () => (evaluated++ === 0 ? (site.onWindow ?? []) : (site.links ?? [])),
        close: async () => undefined,
      };
    }),
  };
  const browser = {
    newContext: vi.fn(async () => context),
    contexts: () => [context],
    close: vi.fn(async () => undefined),
  };
  return { browser, context, visited, launchBrowser: vi.fn(async () => browser as never) };
}

const home = 'https://tienda.test/';
beforeEach(() => pendingBrowsers.clear());

describe('scanGtmContainers', () => {
  it('junta los contenedores de la red y de la página, sin repetir, con las plataformas que envían', async () => {
    const { launchBrowser, browser, context } = fakeLauncher({
      '/': {
        requests: [
          'https://www.googletagmanager.com/gtm.js?id=GTM-BBB2',
          'https://www.google-analytics.com/g/collect?v=2&tid=G-ABCDEF1234&en=page_view',
          'https://bat.bing.com/action/0?ti=1234567&evt=pageLoad',
        ],
        onWindow: ['GTM-AAA1', 'GTM-BBB2', 'G-ABCDEF1234', 'dataLayer'],
      },
    });
    expect(await scanGtmContainers([home, home], { launchBrowser })).toEqual([
      {
        url: home,
        path: '/',
        containerIds: ['GTM-AAA1', 'GTM-BBB2'],
        platforms: [
          { platform: 'bing', id: '1234567' },
          { platform: 'ga4', id: 'G-ABCDEF1234' },
        ],
      },
    ]);
    // La guarda de tráfico queda puesta antes de abrir la primera página.
    expect(context.route).toHaveBeenCalledWith('**/*', expect.any(Function));
    expect(context.route.mock.invocationCallOrder[0]).toBeLessThan(context.newPage.mock.invocationCallOrder[0]!);
    expect(browser.close).toHaveBeenCalled();
    expect(pendingBrowsers.size).toBe(0);
  });

  it('una página que falla no detiene el resto y su motivo no trae el detalle interno', async () => {
    const { launchBrowser } = fakeLauncher({ '/': { fails: true }, '/b': { onWindow: ['GTM-AAA1'] } });
    const pages = await scanGtmContainers([home, `${home}b`], { launchBrowser });
    expect(pages).toMatchObject([
      { containerIds: [], error: expect.stringMatching(/^La página no respondió/) },
      { path: '/b', containerIds: ['GTM-AAA1'] },
    ]);
  });

  it('recorre las rutas enlazadas desde la portada hasta el límite pedido, y nunca más de seis páginas', async () => {
    const links = Array.from({ length: 20 }, (_, index) => `${home}r${index}`);
    const few = fakeLauncher({ '/': { links } });
    await scanGtmContainers([home], { discoverLinks: 2, launchBrowser: few.launchBrowser });
    expect(few.visited).toEqual([home, `${home}r0`, `${home}r1`]);
    const many = fakeLauncher({ '/': { links } });
    await scanGtmContainers([home], { discoverLinks: 50, launchBrowser: many.launchBrowser });
    expect(many.visited).toHaveLength(6);
    const listed = fakeLauncher({});
    await scanGtmContainers(links, { launchBrowser: listed.launchBrowser });
    expect(listed.visited).toHaveLength(6);
  });

  it('rechaza una dirección privada antes de abrir el navegador', async () => {
    const { launchBrowser } = fakeLauncher({});
    await expect(scanGtmContainers([home, 'http://127.0.0.1/'], { launchBrowser })).rejects.toThrow('privada');
    expect(launchBrowser).not.toHaveBeenCalled();
  });

  it('cancelar o apagar cierra también este navegador', async () => {
    let finish!: () => void;
    const { launchBrowser, browser, visited } = fakeLauncher({
      '/': { waitFor: new Promise<void>((resolve) => (finish = resolve)) },
    });
    const scan = scanGtmContainers([home], { launchBrowser });
    await vi.waitFor(() => expect(visited).toHaveLength(1));
    await closeAllQaSessions();
    expect(browser.close).toHaveBeenCalledTimes(1);
    finish();
    await scan;
  });
});

describe('progreso y cancelación', () => {
  it('informa cada página', async () => {
    const progress = vi.fn();
    await scanGtmContainers([home, `${home}b`], {
      launchBrowser: fakeLauncher({}).launchBrowser,
      operation: { progress },
    });
    expect(progress.mock.calls).toEqual([
      [0, 2, 'Revisando /'],
      [1, 2, 'Revisando /b'],
    ]);
  });

  it('al cancelar cierra el navegador, no abre más páginas y no devuelve un resultado a medias', async () => {
    const controller = new AbortController();
    let finish!: () => void;
    const { launchBrowser, browser, visited } = fakeLauncher({
      '/': { fails: true, waitFor: new Promise<void>((resolve) => (finish = resolve)) },
    });
    const operation = { signal: controller.signal };
    const scan = withCancellableBrowser('validation', controller.signal, () =>
      scanGtmContainers([home, `${home}b`], { launchBrowser, operation })
    );
    await vi.waitFor(() => expect(visited).toHaveLength(1));
    controller.abort(new Error('cancelado'));
    await vi.waitFor(() => expect(browser.close).toHaveBeenCalled());
    finish();
    await expect(scan).rejects.toThrow('cancelado');
    expect(visited).toEqual([home]);
  });

  it('cancelada mientras el navegador abría, lo cierra sin visitar nada', async () => {
    const controller = new AbortController();
    const { launchBrowser, browser, visited } = fakeLauncher({});
    launchBrowser.mockImplementation(async () => {
      controller.abort(new Error('cancelado'));
      return browser as never;
    });
    await expect(
      scanGtmContainers([home], { launchBrowser, operation: { signal: controller.signal } })
    ).rejects.toThrow('cancelado');
    expect(browser.close).toHaveBeenCalled();
    expect(visited).toEqual([]);
  });
});

describe('gtmIdFromRequestUrl', () => {
  it.each([
    ['https://www.googletagmanager.com/gtm.js?id=GTM-ABC123', 'GTM-ABC123'],
    ['https://www.googletagmanager.com/gtm.js?id=gtm-abc123&l=dataLayer', 'GTM-ABC123'],
    ['https://www.googletagmanager.com/gtag/js?id=G-ABC123', null],
    ['https://www.googletagmanager.com/gtm.js?id=G-ABC123', null],
    ['https://googletagmanager.com.falso.test/gtm.js?id=GTM-ABC123', null],
    ['https://otro.test/gtm.js?id=GTM-ABC123', null],
    ['no es una url', null],
  ])('%s', (url, expected) => expect(gtmIdFromRequestUrl(url)).toBe(expected));
});

describe('pickLinkedRoutes', () => {
  it('solo rutas nuevas del mismo origen, sin anclas, parámetros ni barra final', () => {
    const links = [
      `${home}#menu`,
      `${home}planes/`,
      `${home}planes?x=1`,
      `${home}planes#precio`,
      'https://otra.test/a',
      'mailto:a@b.test',
      '/contacto',
      'http://[',
    ];
    expect(pickLinkedRoutes(home, links, 10)).toEqual([`${home}planes`, `${home}contacto`]);
    expect(pickLinkedRoutes(home, links, 1)).toEqual([`${home}planes`]);
  });
});

it('platformIdsFromRequests no repite una cuenta e ignora envíos sin cuenta', () => {
  const hit = (url: string) => ({ url, method: 'GET', body: undefined, resourceType: 'image' });
  const meta = 'https://www.facebook.com/tr?id=1234567890&ev=PageView';
  expect(
    platformIdsFromRequests(
      [hit(meta), hit(meta.replace('PageView', 'Lead')), hit('https://px.ads.linkedin.com/collect?fmt=js')],
      'tienda.test'
    )
  ).toEqual([{ platform: 'meta', id: '1234567890' }]);
});
