/* eslint-disable @typescript-eslint/no-explicit-any */
// Lee globals del navegador sin tipos propios.
/** Arranque real, otras ventanas, configuraciones rotas y sitios hostiles: el SDK mide y no molesta. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import { attach, openSite, ORIGIN, SDK_PATH, type SiteOptions } from './helpers/sdk-site.js';

const SDK = readFileSync(SDK_PATH, 'utf8');
const TAG = buildTrackingSdkTagHtml({
  url: `${ORIGIN}/tracking-sdk.js`,
  integrity: `sha384-${createHash('sha384').update(SDK).digest('base64')}`,
});
const click = (selector: string) => ({ trigger: 'click', selector });
const custom = { eventType: 'custom', parameters: [] };
const spa = (path: string) => ({
  trigger: 'page-view',
  filters: { pageFilter: { enabled: true, paths: [path], matchType: 'exact', spa: true } },
});

describe.concurrent('SDK: escenarios de arranque y robustez', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => void (browser = await defaultLauncher()), 120_000);
  afterAll(async () => closeBrowser(browser), 120_000);
  const open = (options: SiteOptions) => openSite(browser, options);

  /** Instalación real: el tag primero, el SDK llega cuando se le deja. */
  async function boot(
    body: string,
    head = ''
  ): Promise<{ page: Page; arrive: () => Promise<void>; events: () => Promise<any[]> }> {
    const page = await (await browser.newContext()).newPage();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      (url) => url.origin === ORIGIN,
      async (route) => {
        if (!route.request().url().endsWith('.js'))
          return route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html><head>${TAG}${head}</head><body>${body}</body></html>`,
          });
        await held;
        return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: SDK });
      }
    );
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    return {
      page,
      arrive: async () => {
        release();
        await page.waitForFunction(() => (window as any).__trackingSdkEngineRef);
        await page.waitForTimeout(300);
      },
      events: () =>
        page.evaluate(() =>
          ((window as any).dataLayer ?? [])
            .filter((entry: any) => /\.track$/.test(entry.event))
            .map((entry: any) => ({ name: entry.event_name, ...(entry.event_data ?? {}) }))
        ),
    };
  }

  it('un recorrido que empieza con un clic temprano y sigue en la página a la que ese clic llevó', async ({
    expect,
  }) => {
    const flow = {
      id: 'f',
      name: 'llego',
      eventType: 'custom',
      steps: [{ ...click('#go'), remember: [{ as: 'boton', source: 'innerText' }] }, spa('/quiz')],
      parameters: [{ key: 'boton', source: 'remembered', value: 'boton' }],
    };
    const s = await boot(
      '<button id="go" onclick="this.remove();history.pushState({},\'\',\'/quiz\')">Empezar</button>',
      `<script>window.tracker.registerEvent(${JSON.stringify(flow)})</script>`
    );
    await s.page.click('#go');
    await s.arrive();
    expect(await s.events()).toMatchObject([{ name: 'llego', boton: 'empezar' }]);
    await s.page.context().close();
  });

  it('el mismo recorrido registrado después de que llegó el SDK también se completa', async ({ expect }) => {
    const s = await boot('<button id="go" onclick="history.pushState({},\'\',\'/quiz\')">Empezar</button>');
    await s.page.click('#go');
    await s.arrive();
    await s.page.evaluate((config) => (window as any).tracker.registerEvent(config), {
      id: 'f',
      name: 'llego',
      ...custom,
      steps: [click('#go'), spa('/quiz')],
    });
    expect((await s.events()).map((event) => event.name)).toEqual(['llego']);
    await s.page.context().close();
  });

  it('sin el clic, llegar a la página no completa el recorrido', async ({ expect }) => {
    const s = await boot(
      '',
      `<script>window.tracker.registerEvent(${JSON.stringify({ id: 'f', name: 'llego', ...custom, steps: [click('#go'), spa('/')] })})</script>`
    );
    await s.arrive();
    expect(await s.events()).toEqual([]);
    await s.page.context().close();
  });

  it('lo enviado antes del arranque sale en orden, también con una referencia vieja', async ({ expect }) => {
    const s = await boot(
      '',
      `<script>var viejo = window.tracker; viejo.track('uno', { a: 1 }); viejo.ecommerce('dos', {}, { value: 2 }); viejo.track('tres');</script>`
    );
    expect(await s.events()).toEqual([]);
    await s.arrive();
    await s.page.evaluate(() => (window as any).viejo.track('cuatro'));
    expect((await s.events()).map((event) => event.name)).toEqual(['uno', 'dos', 'tres', 'cuatro']);
    await s.page.context().close();
  });

  it('cargado dos veces no duplica, y el mismo evento registrado dos veces sale una', async ({ expect }) => {
    const event = { id: 'c', name: 'clic', ...custom, ...click('#go') };
    const s = await open({ pages: { '*': '<button id="go">Ir</button>' }, events: [event, event] });
    await s.page.addScriptTag({ path: SDK_PATH });
    await s.page.evaluate((config) => (window as any).tracker.registerEvent(config), event);
    await s.page.click('#go');
    expect(await s.names()).toEqual(['clic']);
    await s.close();
  });

  it('dos campos o dos botones iguales tocados enseguida cuentan los dos', async ({ expect }) => {
    const s = await open({
      pages: {
        '*': '<div data-n="1"><button class="add">Agregar</button></div><div data-n="2"><button class="add">Agregar</button></div>',
      },
      events: [
        {
          id: 'a',
          name: 'add',
          eventType: 'custom',
          ...click('.add'),
          parameters: [{ key: 'n', source: 'data-attribute', value: 'n', elementSelector: 'div' }],
        },
      ],
    });
    await s.page.evaluate(() => document.querySelectorAll<HTMLElement>('.add').forEach((button) => button.click()));
    expect((await s.events()).map((event) => event.n)).toEqual([1, 2]);
    await s.close();
  });

  it('un botón que el sitio redibuja al tocarlo no cuenta dos veces', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<div id="box"><button>Ir</button></div>' },
      events: [
        {
          id: 'a',
          name: 'ir',
          eventType: 'custom',
          ...click('#box button'),
          parameters: [{ key: 'n', source: 'generatedId' }],
        },
      ],
    });
    await s.page.evaluate(() => {
      const box = document.getElementById('box')!;
      box.querySelector('button')!.click();
      box.innerHTML = '<button>Ir</button>';
      box.querySelector('button')!.click();
    });
    expect(await s.names()).toEqual(['ir']);
    await s.close();
  });

  it('mensajes de un iframe: solo del origen permitido y con el tipo pedido', async ({ expect }) => {
    const message = (id: string, origins: string[]) => ({
      id,
      name: id,
      eventType: 'custom',
      trigger: 'postmessage',
      postMessageConfig: { messageType: 'BET', typeKey: 'payload.kind', origins },
      parameters: [{ key: 'value', source: 'postMessageData', value: 'payload.stake' }],
    });
    const s = await open({
      pages: { '*': '<div id="box"></div>' },
      events: [message('permitido', ['http://juegos.test']), message('ajeno', ['http://otro.test'])],
    });
    await s.context.route('http://juegos.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<script>for (const m of ['basura', '{mal', null, 7, { payload: null }, { payload: { kind: 'OTRO', stake: 1 } }, JSON.stringify({ payload: { kind: 'BET', stake: 25 } })]) parent.postMessage(m, '*');</script>`,
      })
    );
    await s.page.evaluate(
      () => (document.getElementById('box')!.innerHTML = '<iframe src="http://juegos.test/"></iframe>')
    );
    // El mensaje válido es el último: cuando sale, los demás ya pasaron.
    await s.page.waitForFunction(
      () => (window as any).dataLayer?.some((entry: any) => entry.event_name === 'permitido'),
      null,
      { timeout: 30_000 }
    );
    expect(await s.events()).toMatchObject([{ name: 'permitido', value: 25 }]);
    await s.close();
  });

  it('contenido agregado después y componentes con shadow DOM', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<main></main>' },
      events: [
        { id: 'n', name: 'nuevo', ...custom, ...click('.late') },
        { id: 'v', name: 'aparece', ...custom, trigger: 'element-visible', selector: '.late' },
        { id: 'w', name: 'componente', ...custom, ...click('x-card') },
      ],
    });
    expect(await s.names()).toEqual([]);
    await s.page.evaluate(() => {
      document.querySelector('main')!.innerHTML = '<button class="late">Tarde</button><x-card></x-card>';
      document.querySelector('x-card')!.attachShadow({ mode: 'open' }).innerHTML = '<button>Dentro</button>';
    });
    expect(await s.names()).toEqual(['aparece']);
    await s.page.click('.late');
    await s.page.evaluate(() => document.querySelector('x-card')!.shadowRoot!.querySelector('button')!.click());
    expect(await s.names()).toEqual(['aparece', 'nuevo', 'componente']);
    await s.close();
  });

  it('configuraciones rotas: nada se cae y el evento bueno sale', async ({ expect }) => {
    const bad: any[] = [
      null,
      {},
      { id: 'a' },
      { id: 'b', name: 'b', trigger: 'inventado', selector: '#go' },
      { id: 'c', name: 'c', ...click('##mal[') },
      { id: 'd', name: 'd', ...click('#go'), when: 'texto' },
      { id: 'e', name: 'e', ...click('#go'), when: [null, { any: 3 }] },
      { id: 'f', name: 'f', steps: [] },
      { id: 'g', name: 'g', steps: [{}] },
      { id: 'h', name: 'h', trigger: 'element-visible', selector: '((' },
      { id: 'i', name: 'i', trigger: 'storage-change' },
      {
        id: 'j',
        name: 'j',
        trigger: 'page-view',
        filters: { pageFilter: { enabled: true, paths: ['['], matchType: 'regex' } },
      },
      { id: 'k', name: 'k', trigger: 'page-view', filters: { pageFilter: { enabled: true } } },
      { id: 'l', name: 'l', trigger: 'text-change', selector: '>>' },
      { id: 'm', name: 'm', multiTriggerMode: 'or', triggers: [null] },
      { id: 'n', name: 'n', trigger: 'page-view', multiTriggerMode: 'or', triggers: 'x' },
    ];
    const s = await open({ pages: { '*': '<button id="go">Ir</button>' } });
    const thrown = await s.page.evaluate(
      (list) =>
        list.flatMap((config, index) => {
          try {
            (window as any).tracker.registerEvent(config);
            return [];
          } catch (error) {
            return [`${index}: ${String(error)}`];
          }
        }),
      bad
    );
    expect(thrown).toEqual([]);
    await s.page.evaluate((config) => (window as any).tracker.registerEvent(config), {
      id: 'z',
      name: 'bueno',
      eventType: 'custom',
      ...click('#go'),
      when: [{ value: 'x', matches: 'x' }],
      parameters: [
        { key: 'p', source: 'innerText', transform: [{ inventado: 1 }, { extract: '(' }] },
        { key: 'q', source: 'no-existe' },
        null,
      ],
    });
    const errors: string[] = [];
    s.page.on('pageerror', (error) => errors.push(error.message));
    await s.page.click('#go');
    expect(await s.names()).toContain('bueno');
    expect(errors).toEqual([]);
    await s.close();
  });

  it('con el almacenamiento bloqueado, un evento simple y una memoria de página siguen funcionando', async ({
    expect,
  }) => {
    const s = await open({
      pages: { '*': '<button id="go">Ir</button>' },
      before: () => {
        for (const name of ['localStorage', 'sessionStorage'])
          Object.defineProperty(window, name, {
            get: () => {
              throw new DOMException('bloqueado', 'SecurityError');
            },
          });
      },
      events: [
        { id: 's', name: 'simple', ...custom, ...click('#go') },
        {
          id: 'w',
          name: 'w',
          ...custom,
          ...click('#go'),
          emit: false,
          remember: [{ as: 'x', source: 'fixed', value: 'ok', scope: 'page' }],
        },
        {
          id: 'm',
          name: 'memoria',
          eventType: 'custom',
          ...click('#go'),
          parameters: [{ key: 'x', source: 'remembered', value: 'x' }],
        },
      ],
    });
    await s.page.click('#go');
    expect(await s.events()).toMatchObject([{ name: 'simple' }, { name: 'memoria', x: 'ok' }]);
    await s.close();
  });

  it('dos pestañas: el recorrido empieza en una y termina en la otra, una sola vez', async ({ expect }) => {
    const options = {
      pages: { '*': '<button id="a">Empezar</button><button id="b">Terminar</button>' },
      events: [{ id: 'f', name: 'fin', ...custom, steps: [click('#a'), click('#b')], otherwise: { name: 'vence' } }],
    };
    const one = await open(options);
    const two = await attach(one.context, options);
    await one.page.click('#a');
    await two.page.click('#b');
    await one.page.click('#b');
    expect([await one.names(), await two.names()]).toEqual([[], ['fin']]);
    await one.close();
  });

  it('la traza explica cada motivo', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<button id="go">Ir</button>' },
      events: [
        { id: 'when', name: 'a', ...custom, ...click('#go'), when: [{ value: 1, equals: 2 }] },
        { id: 'dup', name: 'b', ...custom, ...click('#go'), duplicateConfig: { enabled: true, timeout: 9000 } },
        { id: 'step', name: 'c', ...custom, steps: [click('#nada'), click('#go')] },
        { id: 'exp', name: 'd', ...custom, within: 20000, steps: [click('#go'), click('#nada')] },
      ],
    });
    await s.page.click('#go');
    await s.page.waitForTimeout(600);
    await s.page.click('#go');
    await s.advance(30000);
    expect(await s.reasons('when')).toEqual(['when', 'when']);
    expect(await s.reasons('dup')).toEqual(['emitted', 'duplicate']);
    expect(await s.reasons('step')).toEqual(['step-skipped', 'step-skipped']);
    expect(await s.reasons('exp')).toEqual(['step', 'step', 'expired', 'expired']);
    await s.close();
  });

  it('no altera la red, el historial ni el almacenamiento del sitio', async ({ expect }) => {
    const s = await open({
      pages: { '*': '' },
      api: { '/api/x': { status: 200, body: '{"ok":true}' } },
      events: [
        { id: 'h', name: 'red', ...custom, trigger: 'http-request', xhrConfig: { endpoint: '/api/' } },
        {
          id: 's',
          name: 'dato',
          eventType: 'custom',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'localStorage', key: 'cart' },
          parameters: [],
        },
        { id: 'v', name: 'vista', ...custom, ...spa('/nueva') },
      ],
    });
    const seen = await s.page.evaluate(async () => {
      localStorage.setItem('cart', 'x');
      const body = await (await fetch('/api/x')).json();
      const failed = await fetch('http://127.0.0.1:1/').catch((error) => error.name);
      const aborted = await fetch('/api/x', { signal: AbortSignal.abort() }).catch((error) => error.name);
      const xhr = await new Promise((resolve) => {
        const request = new XMLHttpRequest();
        request.responseType = 'json';
        request.onload = () => resolve(request.response);
        request.open('GET', '/api/x');
        request.send();
      });
      const pushed = history.pushState({ n: 1 }, '', '/nueva');
      let crossOrigin = '';
      try {
        history.pushState({}, '', 'http://otro.test/');
      } catch (error) {
        crossOrigin = (error as Error).name;
      }
      let quota = '';
      try {
        localStorage.setItem('grande', 'x'.repeat(20_000_000));
      } catch (error) {
        quota = (error as Error).name;
      }
      return {
        body,
        failed,
        aborted,
        xhr,
        pushed: pushed === undefined,
        state: history.state,
        crossOrigin,
        quota,
        keys: Object.keys(localStorage),
      };
    });
    expect(seen).toEqual({
      body: { ok: true },
      failed: 'TypeError',
      aborted: 'AbortError',
      xhr: { ok: true },
      pushed: true,
      state: { n: 1 },
      crossOrigin: 'SecurityError',
      quota: 'QuotaExceededError',
      keys: ['cart'],
    });
    expect(await s.names()).toEqual(expect.arrayContaining(['dato', 'red', 'vista']));
    await s.close();
  });

  it('en una página con política estricta y sin eval, sigue midiendo', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<b id="t">P-1</b><button id="go">Ir</button>' },
      headers: { 'content-security-policy': "default-src 'self'; script-src 'self'" },
      events: [
        {
          id: 'c',
          name: 'clic',
          eventType: 'custom',
          ...click('#go'),
          when: [{ value: { source: 'innerText', targetSelector: '#t' }, matches: '^P' }],
          parameters: [{ key: 'n', source: 'computed', operation: 'add', operands: [1, 2] }],
        },
      ],
    });
    await s.page.click('#go');
    expect(await s.events()).toMatchObject([{ n: 3 }]);
    await s.close();
  });

  it('nunca llama a una función del sitio, y descarta un envío gigante', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<button id="go">Ir</button>' },
      before: () => Object.assign(window, { llamadas: 0, app: { f: () => ((window as any).llamadas += 1), ok: 'si' } }),
      events: [
        {
          id: 'c',
          name: 'clic',
          eventType: 'custom',
          ...click('#go'),
          parameters: [
            { key: 'f', source: 'windowVariable', value: 'app.f' },
            { key: 'g', source: 'windowVariable', value: 'app.f.name.x' },
            { key: 'ok', source: 'windowVariable', value: 'app.ok' },
          ],
        },
      ],
    });
    await s.page.click('#go');
    expect(await s.events()).toEqual([{ name: 'clic', ok: 'si' }]);
    await s.page.evaluate(() =>
      (window as any).tracker.track(
        'gigante',
        Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`campo_${i}`, 'x'.repeat(60)]))
      )
    );
    expect([await s.names(), await s.page.evaluate(() => (window as any).llamadas)]).toEqual([['clic'], 0]);
    await s.close();
  });

  it('arranca liviano: sin eventos no toca la red, el historial, el almacenamiento ni vigila el DOM', async ({
    expect,
  }) => {
    const s = await open({
      pages: { '*': '<button id="go">Ir</button>' },
      before: () => {
        const seen = ((window as any).uso = {
          listeners: [] as string[],
          observers: 0,
          native: [fetch, history.pushState, Storage.prototype.setItem, XMLHttpRequest.prototype.open],
        });
        const add = document.addEventListener;
        document.addEventListener = function (this: Document, type: string, ...rest: any[]) {
          seen.listeners.push(type);
          return (add as any).call(this, type, ...rest);
        } as any;
        const Real = MutationObserver;
        (window as any).MutationObserver = class extends Real {
          constructor(work: MutationCallback) {
            super(work);
            seen.observers++;
          }
        };
      },
    });
    const usage = () =>
      s.page.evaluate(() => {
        const { uso } = window as any;
        return {
          listeners: uso.listeners.filter((type: string) => type !== 'DOMContentLoaded'),
          observers: uso.observers,
          native: [fetch, history.pushState, Storage.prototype.setItem, XMLHttpRequest.prototype.open].map(
            (fn, i) => fn === uso.native[i]
          ),
        };
      });
    expect(await usage()).toEqual({ listeners: [], observers: 0, native: [true, true, true, true] });
    await s.page.evaluate(
      (list) => list.forEach((item) => (window as any).tracker.registerEvent(item)),
      [
        { id: 'a', name: 'a', ...custom, ...click('#go') },
        { id: 'b', name: 'b', ...custom, ...click('#otro') },
      ]
    );
    expect(await usage()).toEqual({ listeners: ['click'], observers: 0, native: [true, true, true, true] });
    await s.page.evaluate((item) => (window as any).tracker.registerEvent(item), {
      id: 'c',
      name: 'c',
      ...custom,
      trigger: 'element-visible',
      selector: '#x',
    });
    expect(await usage()).toMatchObject({ observers: 1, native: [true, true, true, true] });
    await s.close();
  });

  it('150 eventos en una página de 5000 nodos: registrar y hacer clic no frena la página', async ({ expect }) => {
    const s = await open({
      pages: { '*': `<div>${'<p><i class="c">x</i></p>'.repeat(2500)}</div><button id="go">Ir</button>` },
    });
    const time = await s.page.evaluate(() => {
      const { tracker } = window as any;
      const start = performance.now();
      for (let i = 0; i < 150; i++)
        tracker.registerEvent({
          id: `e${i}`,
          name: `e${i}`,
          eventType: 'custom',
          trigger: 'click',
          selector: i === 7 ? '#go' : `.c .n${i}, [data-x="${i}"] i`,
          parameters: [{ key: 't', source: 'innerText' }],
        });
      const registered = performance.now();
      document.getElementById('go')!.click();
      return { register: registered - start, click: performance.now() - registered };
    });
    console.info(`150 eventos: registrar ${time.register.toFixed(1)} ms, clic ${time.click.toFixed(1)} ms`);
    expect(time.register).toBeLessThan(200);
    expect(time.click).toBeLessThan(50);
    expect(await s.names()).toEqual(['e7']);
    await s.close();
  });
});
