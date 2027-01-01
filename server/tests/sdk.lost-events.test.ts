/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Eventos que se perdían o salían con un dato equivocado según el momento, y lo que el SDK no debe ocultarle al sitio. */
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type SiteOptions } from './helpers/sdk-site.js';

const custom = { eventType: 'custom' };

describe('SDK - eventos que se perdían', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);
  const open = (options: SiteOptions) => openSite(browser, options);

  it('un flujo que termina en una página espera a que la página dibuje sus datos', async () => {
    const thanks = {
      trigger: 'page-view',
      filters: { pageFilter: { enabled: true, paths: ['/gracias'], matchType: 'exact' } },
    };
    const parameters = [{ key: 'total', source: 'innerText', targetSelector: '#total' }];
    const site = await open({
      pages: {
        '/': '<button id="a">a</button>',
        '/gracias': `<b id="total"></b><script>addEventListener('load', () => (total.textContent = '99'))</script>`,
      },
      events: [
        { ...custom, id: 'f', name: 'flujo', steps: [{ trigger: 'click', selector: '#a' }, thanks], parameters },
        { ...custom, id: 'v', name: 'vista', ...thanks, parameters },
      ],
    });
    await site.page.click('#a');
    await site.go('/gracias');
    const events = await site.events();
    expect(events.map(({ name, total }) => [name, String(total)]).sort()).toEqual([
      ['flujo', '99'],
      ['vista', '99'],
    ]);
    await site.close();
  });

  it('una secuencia que empieza en la página no pierde lo que se vio mientras cargaba', async () => {
    const site = await open({
      pages: { '*': '<p id="banner">Oferta</p><img src="/lenta.png">' },
      before: () => {
        // `load` llega tarde, como con una imagen pesada.
        const add = window.addEventListener.bind(window);
        window.addEventListener = ((type: string, fn: any, options: any) =>
          add(type, type === 'load' ? (event: Event) => setTimeout(fn, 900, event) : fn, options)) as any;
      },
      events: [
        {
          ...custom,
          id: 's',
          name: 'secuencia',
          multiTriggerMode: 'sequence',
          triggers: [{ trigger: 'page-view' }, { trigger: 'element-visible', selector: '#banner' }],
          parameters: [{ key: 'texto', source: 'innerText', targetSelector: '#banner' }],
        },
      ],
    });
    expect(await site.events(1500)).toEqual([expect.objectContaining({ name: 'secuencia', texto: 'oferta' })]);
    await site.close();
  });

  it('un JSON guardado no se envía entero si no se dice qué dato leer; un texto simple sí', async () => {
    const site = await open({
      pages: { '*': '<button id="a">a</button>' },
      before: () => {
        localStorage.setItem('user', '{"email":"ana@correo.test","dni":"45879632"}');
        localStorage.setItem('plan', 'Pro');
      },
      events: [
        {
          ...custom,
          id: 'c',
          name: 'clic',
          trigger: 'click',
          selector: '#a',
          parameters: [
            { key: 'todo', source: 'localStorage', value: 'user' },
            { key: 'plan', source: 'localStorage', value: 'plan' },
            { key: 'dni', source: 'localStorage', value: 'user', capturedValue: 'dni' },
          ],
        },
      ],
    });
    await site.page.click('#a');
    const [event] = await site.events();
    expect(JSON.stringify(event)).not.toContain('ana@correo');
    expect(event).toMatchObject({ plan: 'pro' });
    expect(String(event.dni)).toBe('45879632');
    await site.close();
  });

  it('el sitio se entera una sola vez de un pedido que falló y no atendió', async () => {
    const site = await open({
      pages: { '*': '' },
      events: [{ ...custom, id: 'r', name: 'red', trigger: 'fetch', networkConfig: { url: '/api' } }],
    });
    const heard = await site.page.evaluate(async () => {
      const seen: string[] = [];
      addEventListener('unhandledrejection', (event) => seen.push(String(event.reason)));
      void fetch('http://127.0.0.1:1/x');
      await fetch('http://127.0.0.1:1/y').catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return seen;
    });
    expect(heard).toEqual([expect.stringContaining('Failed to fetch')]);
    await site.close();
  });

  it('dos cambios seguidos en el mismo campo son dos, y el mismo valor repetido es uno', async () => {
    const site = await open({
      pages: { '*': '<select id="s"><option>uno<option>dos<option>tres</select>' },
      events: [
        {
          ...custom,
          id: 'c',
          name: 'cambio',
          trigger: 'change',
          selector: '#s',
          parameters: [{ key: 'v', source: 'value' }],
        },
      ],
    });
    await site.page.evaluate(() => {
      const select = document.querySelector('select')!;
      for (const value of ['dos', 'dos', 'tres']) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect((await site.events()).map((event) => event.v)).toEqual(['dos', 'tres']);
    await site.close();
  });

  it('text-change ve el cambio aunque el sitio dibuje el elemento de nuevo, y calla si dice lo mismo', async () => {
    const site = await open({
      pages: { '*': '<div id="w"><span id="n">1</span></div>' },
      events: [
        {
          ...custom,
          id: 't',
          name: 'texto',
          trigger: 'text-change',
          selector: '#n',
          parameters: [{ key: 'v', source: 'innerText' }],
        },
      ],
    });
    const draw = (text: string) =>
      site.page.evaluate((value) => (document.querySelector('#w')!.innerHTML = `<span id="n">${value}</span>`), text);
    await draw('1');
    expect(await site.events()).toEqual([]);
    await draw('2');
    expect((await site.events()).map((event) => String(event.v))).toEqual(['2']);
    await draw('2');
    await draw('3');
    expect((await site.events()).map((event) => String(event.v))).toEqual(['2', '3']);
    await site.close();
  });

  it('element-removed cuenta cada elemento cuando sale el contenedor', async () => {
    const site = await open({
      pages: { '*': '<ul id="l"><li class="i">a</li><li class="i">b</li></ul>' },
      events: [
        {
          ...custom,
          id: 'q',
          name: 'quitado',
          trigger: 'element-removed',
          selector: '.i',
          parameters: [{ key: 'v', source: 'innerText' }],
        },
      ],
    });
    await site.page.evaluate(() => document.querySelector('#l')!.remove());
    expect((await site.events()).map((event) => event.v)).toEqual(['a', 'b']);
    await site.close();
  });

  it('un clic anterior al arranque conserva su ruta aunque el evento espere', async () => {
    const site = await open({ pages: { '*': '<button id="a">a</button>' }, path: '/otra' });
    await site.page.evaluate(() => {
      const { tracker } = window as any;
      tracker._early = [
        { type: 'click', target: document.querySelector('#a'), time: Date.now(), path: '/inicio', done: {} },
      ];
      for (const delayMs of [0, 100])
        tracker.registerEvent({
          id: `e${delayMs}`,
          name: `e${delayMs}`,
          eventType: 'custom',
          trigger: 'click',
          selector: '#a',
          delayMs,
          parameters: [{ key: 'ruta', source: 'pagePath' }],
        });
    });
    expect((await site.events()).map(({ name, ruta }) => [name, ruta])).toEqual([
      ['e0', '/inicio'],
      ['e100', '/inicio'],
    ]);
    await site.close();
  });
});
