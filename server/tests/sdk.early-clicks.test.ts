/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) con el tag de instalación real, y lee globals del navegador sin tipos propios.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Page } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';

/** Clics y envíos que ocurren entre la carga de GTM y la del SDK: el tag de instalación los anota y el SDK los mide al llegar. */
const SDK = readFileSync(fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url)), 'utf8');
const ORIGIN = 'http://127.0.0.1:51998';
const TAG = buildTrackingSdkTagHtml({
  url: `${ORIGIN}/tracking-sdk.js`,
  integrity: `sha384-${createHash('sha384').update(SDK).digest('base64')}`,
});
const EVENT = `{ id: 'go', name: 'Clic Ir', eventType: 'custom', trigger: 'click', selector: '#go', filters: { pageFilter: { enabled: true, paths: ['/inicio'], matchType: 'exact' } }, parameters: [{ key: 'ruta', source: 'pagePath' }] }`;
const page_ = (head: string) =>
  `<!doctype html><html><head>${TAG}${head}</head><body><button id="go">Ir</button></body></html>`;

describe('SDK - clics anteriores a la carga', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  /** Abre la página con el SDK retenido; `arrive` lo deja llegar. */
  async function open(
    head: string
  ): Promise<{ page: Page; arrive: () => Promise<void>; events: () => Promise<any[]> }> {
    const page = await (await browser.newContext()).newPage();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`${ORIGIN}/inicio`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: page_(head) })
    );
    await page.route(`${ORIGIN}/tracking-sdk.js`, async (route) => {
      await held;
      await route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: SDK });
    });
    await page.goto(`${ORIGIN}/inicio`, { waitUntil: 'domcontentloaded' });
    return {
      page,
      arrive: async () => {
        release();
        await page.waitForFunction(() => (window as any).__trackingSdkVersion);
      },
      events: () =>
        page.evaluate(() => (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track')),
    };
  }

  it('mide el clic hecho antes de que llegue el SDK, una sola vez y con la ruta en la que ocurrió', async () => {
    const { page, arrive, events } = await open(`<script>window.tracker.registerEvent(${EVENT});</script>`);
    await page.click('#go');
    await page.evaluate(() => history.pushState({}, '', '/otra'));
    expect(await page.evaluate(() => (window as any).trackerQueue.map((item: any[]) => item[0]))).toEqual([
      'register',
      'early',
    ]);
    await arrive();
    const found = await events();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ event_name: 'clic_ir' });
    expect(JSON.stringify(found[0])).toContain('/inicio');

    // Ya en otra ruta, el filtro de página vuelve a mirar la ruta actual.
    await page.click('#go');
    expect(await events()).toHaveLength(1);
    await page.context().close();
  }, 120_000);

  it('mide el clic aunque la página haya quitado el botón al cambiar de pantalla antes de que llegue el SDK', async () => {
    const { page, arrive, events } = await open(
      `<script>window.tracker.registerEvent(${EVENT.replace("selector: '#go'", "selector: 'main #go', selectorText: 'Ir'")});</script>`
    );
    await page.evaluate(() => {
      const main = document.createElement('main');
      main.appendChild(document.getElementById('go')!);
      document.body.appendChild(main);
    });
    await page.click('#go');
    await page.evaluate(() => {
      document.querySelector('main')!.remove();
      history.pushState({}, '', '/otra');
    });
    await arrive();
    const found = await events();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ event_name: 'clic_ir' });
    await page.context().close();
  }, 120_000);

  it('un evento que se registra después del arranque también recibe el clic temprano, sin repetirlo', async () => {
    const { page, arrive, events } = await open('');
    await page.click('#go');
    await arrive();
    expect(await events()).toHaveLength(0);
    await page.evaluate(`window.tracker.registerEvent(${EVENT})`);
    expect(await events()).toHaveLength(1);
    await page.evaluate(`window.tracker.registerEvent(${EVENT})`);
    await page.waitForTimeout(700);
    await page.evaluate(`window.tracker.registerEvent(${EVENT})`);
    expect(await events()).toHaveLength(1);
    await page.context().close();
  }, 120_000);

  it('un evento con varios activadores recibe el clic temprano, registrado antes o después del arranque', async () => {
    const multi = (id: string) =>
      `{ id: '${id}', name: '${id}', eventType: 'custom', multiTriggerMode: 'or', triggers: [{ trigger: 'click', selector: '#go' }], parameters: [] }`;
    const { page, arrive, events } = await open(`<script>window.tracker.registerEvent(${multi('antes')});</script>`);
    await page.click('#go');
    await arrive();
    expect((await events()).map((event: any) => event.event_name)).toEqual(['antes']);
    await page.evaluate(`window.tracker.registerEvent(${multi('despues')})`);
    expect((await events()).map((event: any) => event.event_name)).toEqual(['antes', 'despues']);
    await page.context().close();
  }, 120_000);

  it('una referencia a `window.tracker` guardada antes de la carga sigue enviando', async () => {
    // El código de la guía encola en su propia referencia al buzón.
    const guardado = `<script>var q = window.trackerQueue = window.trackerQueue || []; window.guardado = { track: function (n, d) { q.push(['track', n, d]); }, registerEvent: function (c) { q.push(['register', c]); } };</script>`;
    const { page, arrive, events } = await open(guardado);
    await arrive();
    await page.evaluate(`window.guardado.track('tarde', {}); window.guardado.registerEvent(${EVENT})`);
    await page.click('#go');
    expect((await events()).map((event: any) => event.event_name)).toEqual(['tarde', 'clic_ir']);
    await page.context().close();
  }, 120_000);

  it('no repite un clic viejo ni algo que no es un elemento, y anota como máximo 20', async () => {
    const { page, arrive, events } = await open(`<script>window.tracker.registerEvent(${EVENT});</script>`);
    await page.evaluate(() => {
      const w = window as any;
      w.trackerQueue.push(
        ['early', 'click', document.getElementById('go'), '/inicio', Date.now() - 31_000],
        ['early', 'click', 'no-es-un-elemento', '/inicio', Date.now()],
        ['early']
      );
      for (let index = 0; index < 30; index++) document.body.click();
    });
    expect(
      await page.evaluate(() => (window as any).trackerQueue.filter((item: any[]) => item[0] === 'early').length)
    ).toBe(23);
    await arrive();
    expect(await events()).toHaveLength(0);
    await page.click('#go');
    expect(await events()).toHaveLength(1);
    await page.context().close();
  }, 120_000);

  it('con el SDK ya cargado, el tag deja de anotar', async () => {
    const { page, arrive, events } = await open(`<script>window.tracker.registerEvent(${EVENT});</script>`);
    await arrive();
    await page.click('#go');
    await page.click('#go');
    expect(await events()).toHaveLength(1);
    // El SDK ignora un evento idéntico durante 2 segundos.
    await page.waitForTimeout(2200);
    await page.click('#go');
    expect(await events()).toHaveLength(2);
    await page.context().close();
  }, 120_000);
});
