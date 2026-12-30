/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Un sitio de mentira con el SDK real. Los eventos se registran en cada carga de página, como lo hace GTM. */
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page, Route } from 'playwright';

export const SDK_PATH = fileURLToPath(new URL('../../../sdk/tracking-sdk.js', import.meta.url));
export const ORIGIN = 'http://127.0.0.1:51990';

export interface SiteOptions {
  /** El cuerpo de cada ruta. `*` vale para las demás. */
  pages: Record<string, string>;
  events?: object[];
  path?: string;
  /** Respuestas del servidor del sitio, por ruta. */
  api?: Record<string, { status?: number; body: string }>;
  /** Corre antes que el SDK, en cada carga. */
  before?: () => void;
  headers?: Record<string, string>;
}

export interface Site {
  page: Page;
  context: BrowserContext;
  /**
   * Los eventos de la página actual, en una sola pieza por evento. Antes de leer espera a que terminen los
   * pedidos en curso y a que pase `waitMs` en el reloj de la página: con el equipo cargado, los dos se
   * atrasan juntos y no se lee antes de tiempo.
   */
  events: (waitMs?: number) => Promise<any[]>;
  names: (waitMs?: number) => Promise<string[]>;
  go: (path: string) => Promise<void>;
  push: (path: string) => Promise<void>;
  set: (key: string, value: unknown) => Promise<void>;
  advance: (ms: number) => Promise<void>;
  reasons: (id: string) => Promise<string[]>;
  close: () => Promise<void>;
}

export async function openSite(browser: Browser, options: SiteOptions): Promise<Site> {
  const context = await browser.newContext();
  return attach(context, options);
}

export async function attach(
  context: BrowserContext,
  { pages, events = [], path = '/', api = {}, before, headers = {} }: SiteOptions
): Promise<Site> {
  const page = await context.newPage();
  await page.route(
    (url) => url.origin === ORIGIN,
    (route: Route) => {
      const { pathname } = new URL(route.request().url());
      const answer = api[pathname];
      if (answer)
        return route.fulfill({ status: answer.status ?? 200, contentType: 'application/json', body: answer.body });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers,
        body: `<!doctype html><html><head><title>Sitio</title></head><body>${pages[pathname] ?? pages['*'] ?? ''}</body></html>`,
      });
    }
  );
  let inFlight = 0;
  page.on('request', () => inFlight++);
  page.on('requestfinished', () => inFlight--);
  page.on('requestfailed', () => inFlight--);
  /** Una navegación en curso destruye la página en la que se preguntó: se vuelve a preguntar en la nueva. */
  const inPage = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (attempt >= 5 || !/Execution context was destroyed|navigation/i.test(String(error))) throw error;
        await page.waitForLoadState('domcontentloaded');
      }
    }
  };
  const settle = async (waitMs: number) => {
    const until = Date.now() + 10_000;
    do {
      await inPage(() => page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), waitMs));
    } while (inFlight > 0 && Date.now() < until);
  };
  if (before) await page.addInitScript(before);
  await page.addInitScript({ path: SDK_PATH });
  await page.addInitScript((list) => {
    if (window.top === window)
      document.addEventListener('DOMContentLoaded', () =>
        list.forEach((item) => (window as any).tracker.registerEvent(item))
      );
  }, events as any[]);
  await page.goto(ORIGIN + path);
  const read = async (waitMs = 350) => {
    if (waitMs > 0) await settle(waitMs);
    return inPage(() =>
      page.evaluate(() =>
        ((window as any).dataLayer ?? [])
          .filter((entry: any) => /\.track$/.test(entry.event))
          .map((entry: any) => ({
            name: entry.event_name,
            ...(entry.event_data ?? {}),
            ...(entry.ecommerce ? { ecommerce: entry.ecommerce } : {}),
          }))
      )
    );
  };
  return {
    page,
    context,
    events: read,
    names: async (waitMs) => (await read(waitMs)).map((event: any) => event.name),
    go: async (to) => void (await page.goto(ORIGIN + to)),
    push: (to) => page.evaluate((url) => history.pushState({}, '', url), to),
    set: (key, value) =>
      page.evaluate(
        ([k, v]) => localStorage.setItem(k!, v!),
        [key, typeof value === 'string' ? value : JSON.stringify(value)]
      ),
    advance: (ms) => page.evaluate((value) => (window as any).tracker.advanceTime(value), ms),
    reasons: (id) =>
      page.evaluate(
        (own) =>
          (window as any).tracker
            .getTrace()
            .filter((note: any) => note.id === own)
            .map((note: any) => note.reason),
        id
      ),
    close: () => context.close(),
  };
}
