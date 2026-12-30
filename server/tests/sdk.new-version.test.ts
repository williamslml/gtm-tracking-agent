/* eslint-disable @typescript-eslint/no-explicit-any */
// Lee globals del navegador sin tipos propios.
/** El SDK avisa que hay una versión nueva solo en la vista previa de GTM. */
import { readFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { ORIGIN, SDK_PATH } from './helpers/sdk-site.js';

const LIST = 'https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@main/sdk/changelog.json';
const current = /__trackingSdkVersion = '([\d.]+)'/.exec(readFileSync(SDK_PATH, 'utf8'))![1]!;
const next = (list: object[]) => JSON.stringify({ versions: list });
const NEWER = next([
  { version: '99.10.0', level: 'optional', note: 'Agrega algo.' },
  { version: '99.9.0', level: 'recommended', note: 'Evita perder %s eventos.' },
  { version: '1.0.0', level: 'recommended', note: 'Vieja.' },
]);

describe.concurrent('SDK: aviso de versión nueva', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => void (browser = await defaultLauncher()), 120_000);
  afterAll(async () => closeBrowser(browser), 120_000);

  interface Visit {
    query?: string;
    body?: string;
    status?: number;
    html?: string;
    cookie?: boolean;
    event?: object;
  }
  async function visit({ query = '', body = NEWER, status = 200, html = '', cookie = false, event }: Visit) {
    const context = await browser.newContext();
    if (cookie) await context.addCookies([{ name: '__TAG_ASSISTANT', value: 'x', url: ORIGIN }]);
    const page = await context.newPage();
    const requests: Array<Record<string, string>> = [];
    const lines: string[] = [];
    const errors: string[] = [];
    page.on('console', (message) => lines.push(message.text()));
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(
      (url) => url.origin === ORIGIN,
      (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html ${html}><body></body></html>` })
    );
    await page.route(LIST, async (route) => {
      requests.push(await route.request().allHeaders());
      return route.fulfill({
        status,
        headers: { 'access-control-allow-origin': '*' },
        contentType: 'application/json',
        body,
      });
    });
    await page.goto(`${ORIGIN}/${query}`);
    await page.addScriptTag({ path: SDK_PATH });
    if (event) await page.evaluate((config) => (window as any).tracker.registerEvent(config), event as any);
    await page.waitForTimeout(3_500);
    const pushed = await page.evaluate(
      () => ((window as any).dataLayer ?? []).filter((item: any) => /\.track$/.test(item.event)).length
    );
    await context.close();
    return { requests, errors, pushed, news: lines.filter((line) => line.includes('versión nueva')) };
  }

  it('un visitante no descarga ni ve nada', async ({ expect }) => {
    for (const query of ['', '?gtm_debug=', '?x=gtm_debug'])
      expect(await visit({ query })).toMatchObject({ requests: [], news: [] });
  });

  it.for<[string, Visit]>([
    ['el parámetro', { query: '?gtm_debug=1735' }],
    ['la cookie', { cookie: true }],
    ['la extensión', { html: 'data-tag-assistant-present="true"' }],
  ])(
    'en la vista previa, reconocida por %s, dice cuál es la nueva, el motivo recomendado y dónde actualizar',
    async ([, options], { expect }) => {
      const { news, requests } = await visit(options);
      expect(news).toHaveLength(1);
      expect(news[0]).toContain(`v${current}: hay una versión nueva, la 99.10.0.`);
      expect(news[0]).toContain('Recomendada: Evita perder %s eventos.');
      expect(news[0]).toContain('sdk/README.md#actualizar');
      expect(requests).toHaveLength(1);
      expect(requests[0]).not.toHaveProperty('referer');
      expect(requests[0]).not.toHaveProperty('cookie');
    }
  );

  it('no avisa si está al día, y una lista rota o ausente no rompe nada', async ({ expect }) => {
    const bodies = [
      next([{ version: current, level: 'recommended', note: 'x' }]),
      'no es json',
      '{}',
      'null',
      '{"versions":[null,{"version":"99.0"}]}',
    ];
    for (const result of await Promise.all(bodies.map((body) => visit({ query: '?gtm_debug=1', body }))))
      expect(result).toMatchObject({ news: [], errors: [] });
    expect(await visit({ query: '?gtm_debug=1', status: 404 })).toMatchObject({ news: [], errors: [] });
  });

  it('el pedido no cuenta como uno del sitio', async ({ expect }) => {
    const event = {
      id: 'red',
      name: 'pedido',
      eventType: 'custom',
      trigger: 'http-request',
      xhrConfig: { endpoint: 'jsdelivr', method: 'ANY' },
      parameters: [],
    };
    expect(await visit({ query: '?gtm_debug=1', event })).toMatchObject({ pushed: 0, news: [expect.any(String)] });
  });
});
