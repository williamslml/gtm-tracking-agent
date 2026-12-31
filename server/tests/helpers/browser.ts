/**
 * Navegador real para las pruebas: el Edge o Chrome instalado, sin ventana. Un solo
 * proceso por archivo; cada «lanzamiento» recibe contextos propios y su cierre los cierra.
 */
import type { Route } from 'playwright';
import { isGtmScript } from '../../src/browser/route-interceptor.js';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser, BrowserContext } from 'playwright';
import { closeBrowser, defaultLauncher, type BrowserLauncher } from '../../src/browser/sessions.js';

export const REAL_BROWSER_TIMEOUT_MS = 120_000;

export interface SharedBrowser {
  launcher: BrowserLauncher;
  /** Lanzamientos que todavía no se cerraron. */
  openLaunches: () => number;
  close: () => Promise<void>;
}

export function sharedBrowser(): SharedBrowser {
  let real: Promise<Browser> | undefined;
  let open = 0;
  return {
    launcher: async () => {
      const browser = await (real ??= defaultLauncher());
      const own: BrowserContext[] = [];
      let closed = false;
      open++;
      return {
        contexts: () => own,
        newContext: async (options: Parameters<Browser['newContext']>[0]) => {
          const context = await browser.newContext(options);
          own.push(context);
          return context;
        },
        close: async () => {
          if (!closed) open--;
          closed = true;
          await Promise.all(own.map((context) => context.close()));
        },
      } as unknown as Browser;
    },
    openLaunches: () => open,
    close: async () => {
      if (real) await closeBrowser(await real);
    },
  };
}

export interface LocalServer {
  port: number;
  close: () => void;
}

export async function localServer(handler: RequestListener): Promise<LocalServer> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

type SsrfGuard = typeof import('../../src/lib/ssrf-guard.js');

/** La guarda real, salvo para los nombres de prueba, que se resuelven a este equipo. */
export function guardWithLocalHosts(real: SsrfGuard, hosts: ReadonlySet<string>): SsrfGuard {
  const isLocal = (url: string) => URL.canParse(url) && hosts.has(new URL(url).hostname);
  return {
    ...real,
    assertPublicHttpUrl: async (url) => {
      if (!isLocal(url)) await real.assertPublicHttpUrl(url);
    },
    resolvePublicAddresses: async (hostname) =>
      hosts.has(hostname) ? [{ address: '127.0.0.1', family: 4 }] : real.resolvePublicAddresses(hostname),
  };
}

/** `context.route` simulado de una página que carga esos contenedores desde Google. */
export const routeServing =
  (...ids: string[]) =>
  async (matcher: unknown, handler: (route: Route) => Promise<void>): Promise<void> => {
    if (matcher !== isGtmScript) return;
    for (const id of ids) {
      const request = {
        url: () => `https://www.googletagmanager.com/gtm.js?id=${id}`,
        response: async () => ({ ok: () => true }),
      };
      await handler({ request: () => request, continue: async () => undefined } as unknown as Route);
    }
  };

/** Lo que la guarda pide a un contexto simulado para vigilar las redirecciones. */
export const redirectWatch = () => ({
  on: () => undefined,
  browser: () => ({
    newBrowserCDPSession: async () => ({
      on: () => undefined,
      send: async () => undefined,
      detach: async () => undefined,
    }),
  }),
});
