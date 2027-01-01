/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Detección: qué activa un evento, cuántas veces y qué no toca del sitio. */
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, ORIGIN, type SiteOptions } from './helpers/sdk-site.js';

const click = { eventType: 'custom', trigger: 'click', selector: '#go' };
const param = (key: string, source: string, rest: object = {}) => ({ key, source, ...rest });

describe('SDK - detección', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  const open = (options: Partial<SiteOptions>) =>
    openSite(browser, { pages: { '*': '<button id="go">Ir</button>' }, ...options });

  it('vigilar el almacenamiento no le avisa al sitio de sus propias escrituras', async () => {
    const config = { storageType: 'localStorage', key: 'carro' };
    const site = await open({
      events: [
        { id: 'uno', name: 'uno', eventType: 'custom', trigger: 'storage-change', storageChangeConfig: config },
        {
          id: 'dos',
          name: 'dos',
          eventType: 'custom',
          multiTriggerMode: 'or',
          triggers: [{ id: 'a', trigger: 'storage-change', storageChangeConfig: config }],
        },
      ],
    });
    const heard = await site.page.evaluate(() => {
      let count = 0;
      window.addEventListener('storage', () => {
        count++;
        localStorage.setItem('eco', String(count));
      });
      localStorage.setItem('carro', '1');
      localStorage.setItem('otra', '1');
      return count;
    });
    expect(heard).toBe(0);
    expect((await site.names()).sort()).toEqual(['dos', 'uno']);

    // Lo que cambia otra pestaña se sigue contando. Dos eventos iguales en menos de dos segundos cuentan como uno.
    await site.page.waitForTimeout(2100);
    const other = await site.context.newPage();
    await other.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
    await other.goto(ORIGIN);
    await other.evaluate(() => localStorage.setItem('carro', '2'));
    await expect.poll(() => site.names(0)).toHaveLength(3);
    await site.close();
  });

  it('storage-change ve el cambio de una cookie, también después de un signo igual, y solo en su clave', async () => {
    const site = await open({
      before: () => (document.cookie = 'token=a=1'),
      events: [
        {
          id: 'c',
          name: 'cambio',
          eventType: 'custom',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'cookie', key: 'token' },
          parameters: [param('valor', 'cookie', { value: 'token' })],
        },
      ],
    });
    await site.page.evaluate(() => (document.cookie = 'otra=1'));
    expect(await site.names(1200)).toEqual([]);
    await site.page.evaluate(() => (document.cookie = 'token=a=2'));
    await expect.poll(() => site.events(0)).toEqual([{ name: 'cambio', valor: 'a=2' }]);
    await site.close();
  });

  it('una respuesta vacía o de texto se mide, sin errores en la página, aunque el sitio lea el cuerpo primero', async () => {
    const request = (path: string) => ({
      id: path,
      name: path,
      eventType: 'custom',
      trigger: 'http-request',
      xhrConfig: { endpoint: `/api/${path}`, captureResponse: true },
      parameters: [param('texto', 'httpResponseData')],
    });
    const site = await open({
      api: { '/api/creado': { status: 201, body: '' }, '/api/texto': { body: 'listo' } },
      events: ['creado', 'texto', 'sin_cuerpo', 'raro'].map(request),
    });
    const errors: string[] = [];
    site.page.on('pageerror', (error) => errors.push(error.message));
    await site.page.route(
      (url) => url.pathname === '/api/sin_cuerpo',
      (route) => route.fulfill({ status: 204 })
    );
    const read = await site.page.evaluate(async () => {
      const bodies = [];
      for (const path of ['creado', 'texto', 'sin_cuerpo']) bodies.push(await (await fetch(`/api/${path}`)).text());
      return bodies;
    });
    expect(read).toEqual(['', 'listo', '']);
    expect(await site.events()).toEqual([
      { name: 'creado' },
      { name: 'texto', texto: 'listo' },
      { name: 'sin_cuerpo' },
    ]);
    expect(errors).toEqual([]);
    await site.close();
  });

  it('una secuencia que vence vuelve a empezar, y repetir el primer paso renueva el plazo', async () => {
    const site = await open({
      pages: { '*': '<button id="a">A</button><button id="b">B</button>' },
      events: [
        {
          id: 's',
          name: 'secuencia',
          eventType: 'custom',
          multiTriggerMode: 'sequence',
          sequenceConfig: { timeout: 60_000 },
          triggers: [
            { id: 'a', trigger: 'click', selector: '#a' },
            { id: 'b', trigger: 'click', selector: '#b' },
          ],
        },
      ],
    });
    // Los clics repetidos en menos de medio segundo cuentan como uno.
    const press = async (id: string) => {
      await site.page.waitForTimeout(550);
      await site.page.click(id);
    };
    await press('#a');
    await site.advance(61_000);
    await press('#b');
    expect(await site.names()).toEqual([]);
    await press('#a');
    await site.advance(40_000);
    await press('#a');
    await site.advance(40_000);
    await press('#b');
    expect(await site.names()).toEqual(['secuencia']);
    await site.close();
  });

  it.each(['or', 'and', 'sequence'])(
    'una combinación %s sigue viva si la primera vez no cumplió el filtro o la condición, y sale una sola vez',
    async (multiTriggerMode) => {
      const site = await open({
        pages: { '*': '<button id="a">A</button><button id="b">B</button>' },
        events: [
          {
            id: 'm',
            name: 'combinado',
            eventType: 'custom',
            multiTriggerMode,
            triggers: [
              { id: 'a', trigger: 'click', selector: '#a' },
              { id: 'b', trigger: 'click', selector: '#b' },
            ],
            filters: { pageFilter: { enabled: true, paths: ['/pago'], matchType: 'exact' } },
            when: [{ value: { source: 'localStorage', value: 'listo' }, equals: 'si' }],
          },
        ],
      });
      const press = async () => {
        for (const id of ['#a', '#b']) await site.page.click(id);
        const names = await site.names(600);
        return names.length;
      };
      expect(await press()).toBe(0);
      await site.push('/pago');
      expect(await press()).toBe(0);
      await site.set('listo', 'si');
      expect(await press()).toBe(1);
      expect(await press()).toBe(1);
      await site.close();
    }
  );

  it('mientras una combinación espera un dato no se repite, y si el dato no llega vuelve a estar disponible', async () => {
    const site = await open({
      events: [
        {
          id: 'm',
          name: 'espera',
          eventType: 'custom',
          multiTriggerMode: 'or',
          triggers: [{ id: 'a', trigger: 'click', selector: '#go' }],
          waitFor: { source: 'localStorage', value: 'pedido', timeoutMs: 800 },
        },
      ],
    });
    await site.page.click('#go');
    await expect.poll(() => site.reasons('m')).toEqual(['waitFor']);
    await site.page.click('#go');
    await site.page.waitForTimeout(550);
    await site.page.click('#go');
    await site.set('pedido', '1');
    expect(await site.names(1000)).toEqual(['espera']);
    await site.close();
  });

  it('un filtro de red lee solo el pedido que coincide, con dirección corta o completa', async () => {
    const site = await open({
      api: { '/api/otro': { body: '{"total":999}' }, '/api/pedido': { body: '{"total":50}' } },
      events: [
        {
          ...click,
          id: 'c',
          name: 'clic',
          parameters: [
            param('corto', 'httpResponseData', { value: 'total', httpUrlFilter: '/api/pedido' }),
            param('completo', 'httpResponseData', { value: 'total', httpUrlFilter: `${ORIGIN}/api/pedido` }),
          ],
        },
        {
          id: 'r',
          name: 'red',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/otro', captureResponse: true },
        },
      ],
    });
    await site.page.evaluate(() => fetch('/api/otro'));
    expect(await site.names()).toEqual(['red']);
    await site.page.click('#go');
    expect((await site.events())[1]).toEqual({ name: 'clic' });
    await site.page.evaluate(() => fetch('/api/pedido'));
    await site.page.waitForTimeout(2100); // Dos eventos iguales en menos de dos segundos cuentan como uno.
    await site.page.click('#go');
    expect((await site.events())[2]).toEqual({ name: 'clic', corto: 50, completo: 50 });
    await site.close();
  });

  it('la respuesta de red se lee en alternativas, condiciones y pasos de un flujo', async () => {
    const network = { eventType: 'custom', trigger: 'http-request', xhrConfig: { endpoint: '/api/pedido' } };
    const total = { source: 'httpResponseData', value: 'total' };
    const site = await open({
      api: { '/api/pedido': { body: '{"total":50}' } },
      events: [
        {
          ...network,
          id: 'a',
          name: 'alternativa',
          parameters: [param('total', 'urlParam', { value: 'no', fallbacks: [total] })],
        },
        { ...network, id: 'c', name: 'condicion', when: [{ value: total, atLeast: 50 }] },
        {
          id: 'f',
          name: 'flujo',
          eventType: 'custom',
          steps: [{ trigger: 'http-request', xhrConfig: network.xhrConfig, remember: [{ as: 'total', ...total }] }],
          parameters: [param('total', 'remembered', { value: 'total' })],
        },
      ],
    });
    await site.page.evaluate(() => fetch('/api/pedido'));
    expect((await site.events()).sort((x, y) => x.name.localeCompare(y.name))).toEqual([
      { name: 'alternativa', total: 50 },
      { name: 'condicion' },
      { name: 'flujo', total: 50 },
    ]);
    await site.close();
  });

  it('un XMLHttpRequest reutilizado cuenta cada envío una vez, con sus propios datos', async () => {
    const site = await open({
      api: { '/api/1': { body: '{"n":"uno"}' }, '/api/2': { body: '{"n":"dos"}' }, '/api/3': { body: '{"n":"tres"}' } },
      events: [
        {
          id: 'x',
          name: 'pedido',
          eventType: 'custom',
          trigger: 'xhr',
          xhrConfig: { endpoint: '/api/', statusCodes: [200] },
          parameters: [
            param('n', 'httpResponseData', { value: 'n' }),
            param('enviado', 'httpRequestPayload'),
            // Lo que el sitio dibuja al recibir la respuesta ya está en la página.
            param('visto', 'innerText', { targetSelector: '#go' }),
          ],
        },
      ],
    });
    await site.page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const xhr = new XMLHttpRequest();
          let turn = 1;
          const send = () => {
            xhr.open('POST', `/api/${turn}`);
            xhr.send(`envio ${'abc'[turn - 1]}`);
          };
          // El sitio vuelve a usar el mismo objeto dentro de su propia respuesta.
          xhr.onload = () => {
            document.querySelector('#go')!.textContent = JSON.parse(xhr.responseText).n;
            if (turn++ < 3) send();
            else resolve();
          };
          send();
        })
    );
    expect(await site.events()).toEqual([
      { name: 'pedido', n: 'uno', enviado: 'envio a', visto: 'uno' },
      { name: 'pedido', n: 'dos', enviado: 'envio b', visto: 'dos' },
      { name: 'pedido', n: 'tres', enviado: 'envio c', visto: 'tres' },
    ]);
    await site.close();
  });

  it('con el almacenamiento bloqueado o lleno, la frecuencia limita y los flujos avanzan', async () => {
    for (const before of [
      () => {
        for (const name of ['localStorage', 'sessionStorage'])
          Object.defineProperty(window, name, {
            get() {
              throw new DOMException('bloqueado', 'SecurityError');
            },
          });
      },
      () => {
        Storage.prototype.setItem = () => {
          throw new DOMException('lleno', 'QuotaExceededError');
        };
      },
    ]) {
      const site = await open({
        before,
        events: [
          { ...click, id: 'u', name: 'una', frequency: { max: 1, per: 'user' } },
          {
            id: 'f',
            name: 'flujo',
            eventType: 'custom',
            steps: [
              { trigger: 'click', selector: '#go' },
              { trigger: 'postmessage', postMessageConfig: { messageType: 'fin' } },
            ],
          },
        ],
      });
      await site.page.click('#go');
      await site.page.waitForTimeout(2100);
      await site.page.click('#go');
      expect(await site.names()).toEqual(['una']);
      expect(await site.reasons('u')).toEqual(['emitted', 'frequency']);
      await site.page.evaluate(() => window.postMessage({ type: 'fin' }, '*'));
      await expect.poll(() => site.names(0)).toEqual(['una', 'flujo']);
      await site.close();
    }
  });

  it('element-visible no guarda los elementos quitados y observa cada uno una sola vez', async () => {
    const site = await open({
      pages: { '*': '<div id="lista"></div>' },
      before: () => {
        const observe = IntersectionObserver.prototype.observe;
        Object.assign(window, { observados: new Set() });
        IntersectionObserver.prototype.observe = function (target) {
          (window as any).observados.add(target);
          return observe.call(this, target);
        };
      },
      events: [{ id: 'v', name: 'visible', eventType: 'custom', trigger: 'element-visible', selector: '.fila' }],
    });
    const state = await site.page.evaluate(async () => {
      const list = document.querySelector('#lista')!;
      for (let i = 0; i < 3; i++) {
        list.insertAdjacentHTML('beforeend', '<p class="fila">fila</p>');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const config = (window as any).tracker._events.v;
      const kept = Object.values(config).filter(
        (value) => Array.isArray(value) && value.some((x) => x instanceof Node)
      );
      return { observed: (window as any).observados.size, kept: kept.length };
    });
    expect(state).toEqual({ observed: 3, kept: 0 });
    expect(await site.names()).toEqual(['visible']);
    await site.close();
  });

  it('un activador que no se delega funciona desde el registro, y un selector roto no frena a los demás', async () => {
    const site = await open({
      events: [
        { id: 'roto', name: 'roto', eventType: 'custom', trigger: 'dblclick', selector: '##(' },
        { id: 'doble', name: 'doble', eventType: 'custom', trigger: 'dblclick', selector: '#go, #nuevo' },
        { id: 'v', name: 'visible', eventType: 'custom', trigger: 'element-visible', selector: '#nuevo' },
      ],
    });
    const errors: string[] = [];
    site.page.on('pageerror', (error) => errors.push(error.message));
    await site.page.dblclick('#go');
    expect(await site.names()).toEqual(['doble']);
    expect(await site.reasons('roto')).toEqual(['invalid']);
    await site.page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button id="nuevo">Nuevo</button>'));
    expect(await site.names()).toEqual(['doble', 'visible']);
    await site.page.waitForTimeout(2100);
    await site.page.dblclick('#nuevo');
    expect(await site.names()).toEqual(['doble', 'visible', 'doble']);
    expect(errors).toEqual([]);
    await site.close();
  });

  it('un activador que no se delega vale en la copia de un elemento, con cualquier id y sin marcar la página', async () => {
    const event = (name: string) => ({
      ...{ id: 'doble clic', eventType: 'custom', trigger: 'dblclick', selector: '.v', name },
      parameters: [param('t', 'innerText')],
    });
    const site = await open({ pages: { '*': '<p class="v">Uno</p>' }, events: [event('primero'), event('segundo')] });
    await site.page.evaluate(() => {
      document.body.append(document.createElement('hr'));
      const copy = document.querySelector('.v')!.cloneNode(true) as Element;
      copy.id = 'copia';
      copy.textContent = 'Dos';
      document.body.append(copy);
    });
    await site.page.dblclick('.v');
    await site.page.dblclick('#copia');
    expect(await site.events()).toEqual([
      { name: 'segundo', t: 'uno' },
      { name: 'segundo', t: 'dos' },
    ]);
    expect(await site.page.evaluate(() => document.querySelector('.v')!.getAttributeNames())).toEqual(['class']);
    await site.close();
  });

  it.each(['and', 'sequence'])(
    'dos activadores sobre el mismo elemento se cumplen con un solo clic (%s)',
    async (mode) => {
      const site = await open({
        events: [
          {
            ...{ id: 'c', name: 'completo', eventType: 'custom', trigger: 'focusin', multiTriggerMode: mode },
            triggers: [
              { id: 'a', trigger: 'focusin', selector: '#go' },
              { id: 'b', trigger: 'click', selector: '#go' },
            ],
          },
        ],
      });
      await site.page.click('#go');
      expect(await site.names()).toEqual(['completo']);
      await site.close();
    }
  );

  it('una dirección que cambia mientras carga la página cuenta una sola vista, con su contenido', async () => {
    const site = await open({
      pages: { '*': '<script>history.replaceState({}, "", "/inicio")</script><h1>Hola</h1>' },
    });
    await site.page.addInitScript(() =>
      (window as any).tracker.registerEvent({
        ...{ id: 'v', name: 'vista', eventType: 'custom', trigger: 'page-view' },
        filters: { pageFilter: { enabled: false, spa: true } },
        parameters: [
          { key: 'p', source: 'pagePath' },
          { key: 't', source: 'innerText', targetSelector: 'h1' },
        ],
      })
    );
    await site.go('/otra');
    expect(await site.events()).toEqual([{ name: 'vista', p: '/inicio', t: 'hola' }]);
    await site.push('/planes');
    expect(await site.events()).toHaveLength(2);
    await site.close();
  });

  it('un evento que espera lee la respuesta o el mensaje que lo activó, no el último', async () => {
    const custom = { eventType: 'custom' };
    const site = await open({
      api: { '/api/a': { body: '{"t":"A"}' }, '/api/b': { body: '{"t":"B"}' } },
      events: [
        {
          ...{ ...custom, id: 'r', name: 'red', trigger: 'http-request', xhrConfig: { endpoint: '/api/a' } },
          ...{ delayMs: 400, parameters: [param('t', 'httpResponseData', { value: 't' })] },
        },
        {
          ...{ ...custom, id: 'm', name: 'mensaje', trigger: 'postmessage', postMessageConfig: { messageType: 'x' } },
          waitFor: { source: 'attribute', targetSelector: '#go', value: 'title' },
          parameters: [param('t', 'postMessageData', { value: 't' })],
        },
        { ...custom, id: 'todos', name: 'todos', emit: false, trigger: 'postmessage' },
      ],
    });
    await site.page.evaluate(async () => {
      window.postMessage({ type: 'x', t: 'uno' }, '*');
      window.postMessage({ type: 'y', t: 'dos' }, '*');
      await fetch('/api/a');
      await fetch('/api/b');
      setTimeout(() => (document.getElementById('go')!.title = 'listo'), 150);
    });
    const sent = Object.fromEntries((await site.events(700)).map(({ name, t }) => [name, t]));
    expect(sent).toEqual({ red: 'a', mensaje: 'uno' });
    await site.close();
  });

  it('un pedido se reconoce por una parte de su dirección completa, aunque el sitio use la corta', async () => {
    const event = (id: string, endpoint: string) => ({
      ...{ id, name: id, eventType: 'custom', trigger: 'http-request', xhrConfig: { endpoint } },
    });
    const site = await open({
      api: { '/api/pedido': { body: '{}' } },
      events: [event('completa', `${ORIGIN}/api/pedido`), event('corta', '/api/pedido'), event('otra', '/api/x')],
    });
    await site.page.evaluate(() => fetch('/api/pedido'));
    expect((await site.names()).sort()).toEqual(['completa', 'corta']);
    await site.close();
  });

  it('mover un elemento no es quitarlo, y volver a escribir el mismo texto no es cambiarlo', async () => {
    const site = await open({
      pages: { '*': '<ul><li class="a">Uno</li><li>Dos</li></ul><p class="t">10</p>' },
      events: [
        { id: 'q', name: 'quitado', eventType: 'custom', trigger: 'element-removed', selector: '.a' },
        { id: 't', name: 'texto', eventType: 'custom', trigger: 'text-change', selector: '.t' },
      ],
    });
    await site.page.evaluate(() => {
      document.querySelector('ul')!.append(document.querySelector('.a')!);
      document.querySelector('.t')!.textContent = '10';
    });
    expect(await site.names()).toEqual([]);
    await site.page.evaluate(() => {
      document.querySelector('.a')!.remove();
      document.querySelector('.t')!.textContent = '11';
    });
    expect((await site.names()).sort()).toEqual(['quitado', 'texto']);
    await site.close();
  });

  it('distingue el método, lee una respuesta que ya llega como objeto y respeta la tecla de una combinación', async () => {
    const custom = { eventType: 'custom' };
    const site = await open({
      api: { '/api/x': { body: '{"plan":"pro"}' } },
      events: [
        {
          ...{ ...custom, id: 'post', name: 'post', trigger: 'http-request' },
          xhrConfig: { endpoint: '/api/x', method: 'POST' },
          parameters: [param('plan', 'httpResponseData', { value: 'plan' })],
        },
        {
          ...{ ...custom, id: 'k', name: 'tecla', trigger: 'keydown', multiTriggerMode: 'or' },
          triggers: [{ id: 'a', trigger: 'keydown', selector: '#go', keyConfig: { key: 'Enter' } }],
        },
      ],
    });
    const send = (method: string) =>
      site.page.evaluate(
        (verb) =>
          new Promise((resolve) => {
            const xhr = new XMLHttpRequest();
            xhr.open(verb, '/api/x');
            xhr.responseType = 'json';
            xhr.onloadend = resolve;
            xhr.send();
          }).then(() => undefined),
        method
      );
    await send('GET');
    await site.page.press('#go', 'a');
    expect(await site.names()).toEqual([]);
    await send('POST');
    await site.page.press('#go', 'Enter');
    expect(await site.events()).toEqual([{ name: 'post', plan: 'pro' }, { name: 'tecla' }]);
    await site.close();
  });

  it('sin Proxy ni fetch mide las pantallas, y no inventa un fetch que el sitio crea que existe', async () => {
    const site = await open({
      before: () => Object.assign(window, { Proxy: undefined, fetch: undefined }),
      events: [
        {
          ...{ id: 'v', name: 'vista', eventType: 'custom', trigger: 'page-view' },
          filters: { pageFilter: { enabled: false, spa: true } },
          parameters: [param('p', 'pagePath'), param('r', 'httpResponseData', { httpUrlFilter: '/api' })],
        },
      ],
    });
    await site.push('/planes');
    expect((await site.events()).map(({ p }) => p)).toEqual(['/', '/planes']);
    expect(await site.page.evaluate(() => typeof window.fetch)).toBe('undefined');
    await site.close();
  });

  it('lo que se guarda en el navegador tiene tope: 10 recorridos, 50 datos y 500 caracteres', async () => {
    const custom = { eventType: 'custom', trigger: 'postmessage', emit: false };
    const site = await open({
      events: [
        { ...custom, id: 'f', name: 'f', steps: [{ trigger: 'postmessage' }, click] },
        ...Array.from({ length: 60 }, (_, i) => ({
          ...{ ...custom, id: `m${i}`, name: 'm' },
          remember: [{ as: `d${i}`, source: 'fixed', value: 'x'.repeat(600) }],
        })),
      ],
    });
    await site.page.evaluate(() => {
      for (let i = 0; i < 15; i++) window.postMessage(i, '*');
    });
    await site.names();
    const kept = await site.page.evaluate(() => ({
      runs: JSON.parse(localStorage.getItem('tracker_flow_f')!).length,
      memory: Object.values<{ v: string }>(JSON.parse(localStorage.getItem('tracker_memory')!)).map((item) => item.v),
    }));
    expect(kept.runs).toBe(10);
    expect(kept.memory).toEqual(Array(50).fill('x'.repeat(500)));
    await site.close();
  });

  it('lo que se registra en el <head> ve la página que llega después, y también un <body> que el sitio cambia entero', async () => {
    const site = await open({ pages: { '*': '<button id="go">Ir</button><p class="aviso">Uno</p>' } });
    await site.page.addInitScript(() => {
      const event = { eventType: 'custom', parameters: [{ key: 't', source: 'innerText' }] };
      const { tracker } = window as any;
      tracker.registerEvent({ ...event, id: 'v', name: 'visible', trigger: 'element-visible', selector: '.aviso' });
      tracker.registerEvent({ ...event, id: 'd', name: 'doble', trigger: 'dblclick', selector: '#go' });
    });
    await site.go('/otra');
    await site.page.dblclick('#go');
    expect(await site.events()).toEqual([
      { name: 'visible', t: 'uno' },
      { name: 'doble', t: 'ir' },
    ]);
    await site.page.evaluate(() => {
      const body = document.createElement('body');
      body.innerHTML = '<p class="aviso">Dos</p>';
      document.documentElement.replaceChild(body, document.body);
    });
    expect((await site.events()).at(-1)).toEqual({ name: 'visible', t: 'dos' });
    await site.close();
  });

  it.each([true, false])('page-view espera el contenido que lee, en cualquier fuente (spa: %s)', async (spa) => {
    const filters = { pageFilter: { enabled: false, spa } };
    const view = (id: string, rest: object) => ({
      id,
      name: id,
      eventType: 'custom',
      trigger: 'page-view',
      filters,
      ...rest,
    });
    const site = await open({
      pages: {
        '*': '<h1 data-k="x" title="titular">Hola</h1><select id="s"><option>Lima</option></select><input id="c" type="checkbox" checked><b>Total</b><i>50</i>',
      },
    });
    const events = [
      view('atributo', { parameters: [param('v', 'attribute', { targetSelector: 'h1', value: 'title' })] }),
      view('opcion', { parameters: [param('v', 'selectedText', { targetSelector: '#s' })] }),
      view('marcado', { parameters: [param('v', 'checked', { targetSelector: '#c' })] }),
      view('cuantos', { parameters: [param('v', 'count', { value: 'h1' })] }),
      view('rotulo', { parameters: [param('v', 'labelValue', { value: 'Total' })] }),
      view('titulo', { parameters: [param('v', 'pageTitle')] }),
      view('alternativa', {
        parameters: [
          param('v', 'urlParam', { value: 'no', fallbacks: [{ source: 'innerText', targetSelector: 'h1' }] }),
        ],
      }),
      view('condicion', { when: [{ value: { source: 'innerText', targetSelector: 'h1' }, equals: 'Hola' }] }),
    ];
    await site.page.addInitScript((list) => {
      list.forEach((item) => (window as any).tracker.registerEvent(item));
    }, events as any[]);
    await site.go('/otra');
    const sent = Object.fromEntries((await site.events()).map(({ name, v }) => [name, v]));
    expect(sent).toEqual({
      atributo: 'titular',
      opcion: 'lima',
      marcado: 'true',
      cuantos: 1,
      rotulo: 50,
      titulo: 'sitio',
      alternativa: 'hola',
      condicion: undefined,
    });
    await site.close();
  });

  it('una página cargada por adelantado no avisa de un recorrido vencido hasta que se abre', async () => {
    const site = await open({
      before: () => {
        localStorage.setItem('tracker_flow_pago', JSON.stringify([{ s: 1, t: 1, m: {} }]));
        Object.defineProperty(document, 'prerendering', { configurable: true, get: () => !(window as any).abierta });
      },
      events: [
        {
          ...{ id: 'pago', name: 'pago', eventType: 'custom' },
          steps: [click, { trigger: 'copy', selector: '#go' }],
          otherwise: { name: 'abandono' },
        },
      ],
    });
    expect(await site.names()).toEqual([]);
    await site.page.evaluate(() => {
      Object.assign(window, { abierta: true });
      document.dispatchEvent(new Event('prerenderingchange'));
    });
    expect(await site.names()).toEqual(['abandono']);
    await site.close();
  });

  it('una página cargada por adelantado no mide red, almacenamiento ni mensajes hasta que se abre', async () => {
    const custom = { eventType: 'custom' };
    const site = await open({
      api: { '/api/x': { body: '{}' } },
      before: () =>
        Object.defineProperty(document, 'prerendering', { configurable: true, get: () => !(window as any).abierta }),
      events: [
        { ...custom, id: 'r', name: 'red', trigger: 'http-request', xhrConfig: { endpoint: '/api/x' } },
        {
          ...custom,
          id: 's',
          name: 'guardado',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'localStorage', key: 'k' },
        },
        { ...custom, id: 'm', name: 'mensaje', trigger: 'postmessage' },
      ],
    });
    await site.page.evaluate(async () => {
      await fetch('/api/x');
      localStorage.setItem('k', '1');
      window.postMessage('hola', '*');
    });
    expect(await site.names()).toEqual([]);
    await site.page.evaluate(() => {
      Object.assign(window, { abierta: true });
      document.dispatchEvent(new Event('prerenderingchange'));
    });
    expect((await site.names()).sort()).toEqual(['guardado', 'mensaje', 'red']);
    await site.close();
  });

  it('elige por el enlace, el tipo de pedido y el valor propio de cada activador', async () => {
    const site = await open({
      pages: {
        '*': '<div>abuelo<p>padre<a href="#ayuda">Uno</a><a href="#pago"><img id="foto" src="/foto.png" alt="">Dos</a></p></div><button id="go">Ir</button>',
      },
      api: { '/api/x': { body: '{}' } },
      events: [
        {
          id: 'enlace',
          name: 'enlace',
          eventType: 'custom',
          trigger: 'click',
          selector: 'a',
          selectorHref: '#pago',
          parameters: [
            param('padre', 'parent'),
            param('abuelo', 'grandparent'),
            param('ancestro', 'ancestor', { parentLevel: 2 }),
            param('foto', 'src', { targetSelector: '#foto' }),
          ],
        },
        {
          id: 'red',
          name: 'solo_xhr',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/x', requestType: 'xhr' },
        },
        {
          id: 'cual',
          name: 'cual',
          eventType: 'custom',
          multiTriggerMode: 'or',
          triggers: [
            { id: 'mensaje', trigger: 'postmessage', postMessageConfig: { messageType: 'nunca' } },
            { id: 'boton', trigger: 'click', selector: '#go' },
          ],
          parameters: [param('origen', 'fixed', { value: 'otro', triggerValues: { mensaje: 'm', boton: 'b' } })],
        },
      ],
    });
    await site.page.click('a[href="#ayuda"]');
    await site.page.evaluate(() => fetch('/api/x'));
    expect(await site.names()).toEqual([]);
    await site.page.click('a[href="#pago"]');
    await site.page.evaluate(() => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/x');
      xhr.send();
    });
    await expect.poll(() => site.names(0)).toEqual(['enlace', 'solo_xhr']);
    await site.page.click('#go');
    const [link, , which] = await site.events();
    expect(link).toMatchObject({ padre: 'padreunodos', foto: `${ORIGIN}/foto.png` });
    expect(link.abuelo).toContain('abuelo');
    expect(link.ancestro).toBe(link.abuelo);
    expect(which).toEqual({ name: 'cual', origen: 'b' });
    await site.close();
  });

  it('borra lo guardado al empezar, en la siguiente interacción y cuando un flujo vence', async () => {
    const site = await open({
      before: () => {
        localStorage.setItem('setItem', 'function (k, v) { /* storageArea */ }');
        for (const key of ['al_empezar', 'despues', 'al_vencer']) localStorage.setItem(key, '1');
        document.cookie = 'galleta=1';
      },
      events: [
        {
          ...click,
          id: 'b',
          name: 'borra',
          deleteStorageConfigs: [
            { storageType: 'localStorage', key: 'al_empezar', timing: 'init' },
            { storageType: 'cookie', key: 'galleta', timing: 'init' },
            { storageType: 'localStorage', key: 'despues', timing: 'after' },
          ],
        },
        {
          id: 'f',
          name: 'flujo',
          eventType: 'custom',
          within: 60_000,
          steps: [
            { trigger: 'click', selector: '#go' },
            { trigger: 'click', selector: '#nunca' },
          ],
          otherwise: {
            name: 'abandono',
            cleanup: { removeStorage: [{ storageType: 'localStorage', key: 'al_vencer' }] },
          },
        },
        {
          id: 's',
          name: 'cambio',
          eventType: 'custom',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'localStorage', key: 'nada' },
        },
      ],
    });
    const kept = () =>
      site.page.evaluate(() => [
        ...['setItem', 'al_empezar', 'despues', 'al_vencer'].filter((key) => localStorage.getItem(key) !== null),
        ...(document.cookie.includes('galleta') ? ['galleta'] : []),
      ]);
    // El resto que dejaban versiones anteriores se quita al vigilar el almacenamiento.
    expect(await kept()).toEqual(['al_empezar', 'despues', 'al_vencer', 'galleta']);
    await site.page.click('#go');
    expect(await site.names()).toEqual(['borra']);
    expect(await kept()).toEqual(['despues', 'al_vencer']);
    await site.page.dispatchEvent('body', 'pointerdown');
    expect(await kept()).toEqual(['al_vencer']);
    await site.advance(61_000);
    expect(await site.names()).toEqual(['borra', 'abandono']);
    expect(await kept()).toEqual([]);
    await site.close();
  });

  it('duplicateConfig con alcance de página vuelve a contar en otra página', async () => {
    const site = await open({
      events: [{ ...click, id: 'd', name: 'una', duplicateConfig: { enabled: true, timeout: 60_000, scope: 'page' } }],
    });
    const press = async () => {
      await site.page.waitForTimeout(2100);
      await site.page.click('#go');
      return (await site.names()).length;
    };
    expect(await press()).toBe(1);
    expect(await press()).toBe(1);
    await site.push('/otra');
    expect(await press()).toBe(2);
    await site.close();
  });

  it('element-visible funciona con una configuración congelada', async () => {
    const site = await open({ pages: { '*': '<p id="a">a</p>' } });
    await site.page.evaluate(() => {
      const config = { id: 'v', name: 'visto', eventType: 'custom', trigger: 'element-visible', selector: '#a' };
      (window as any).tracker.registerEvent(Object.freeze(config));
    });
    expect(await site.names()).toEqual(['visto']);
    await site.close();
  });

  it('una lista de identificadores sigue siendo una lista si el sitio usa Prototype.js', async () => {
    const site = await open({});
    await site.page.evaluate(() => {
      const list = Array.prototype as any;
      list.toJSON = function () {
        return `[${this.join()}]`;
      };
      (window as any).tracker.track('lista', { content_ids: ['A1', 'B2'] });
      delete list.toJSON;
    });
    expect(await site.events()).toEqual([{ name: 'lista', content_ids: ['A1', 'B2'] }]);
    await site.close();
  });

  it('los elementos que aparecen a la vez cuentan en el orden configurado, no en el del navegador', async () => {
    const pairs = Array.from({ length: 12 }, (_, i) => i);
    const seen = (id: string) => ({ trigger: 'element-visible', selector: `#${id}` });
    const custom = { eventType: 'custom' };
    const site = await open({
      pages: { '*': pairs.map((i) => `<i id="a${i}">a</i><i id="b${i}">b</i>`).join('') },
      events: pairs.flatMap((i) => [
        { ...custom, id: `f${i}`, name: `flujo_${i}`, steps: [seen(`a${i}`), seen(`b${i}`)] },
        {
          ...custom,
          id: `s${i}`,
          name: `secuencia_${i}`,
          multiTriggerMode: 'sequence',
          triggers: [seen(`b${i}`), seen(`a${i}`)],
        },
      ]),
    });
    const expected = pairs.flatMap((i) => [`flujo_${i}`, `secuencia_${i}`]).sort();
    await expect.poll(async () => (await site.names(0)).sort(), { timeout: 20_000 }).toEqual(expected);
    await site.close();
  });

  it('un solo clic o una sola vista no cumple dos pasos seguidos, y dos elementos a la vista juntos sí', async () => {
    const go = { trigger: 'click', selector: '#go' };
    const custom = { eventType: 'custom' };
    const site = await open({
      pages: { '*': '<button id="go">Ir</button><p id="a">a</p><p id="b">b</p>' },
      events: [
        { ...custom, id: 's', name: 'secuencia', multiTriggerMode: 'sequence', triggers: [go, go] },
        { ...custom, id: 'f', name: 'flujo', steps: [go, go] },
        { ...custom, id: 'p', name: 'vistas', steps: [{ trigger: 'page-view' }, { trigger: 'page-view' }] },
        {
          ...custom,
          id: 'v',
          name: 'juntos',
          steps: ['#a', '#b'].map((selector) => ({ trigger: 'element-visible', selector })),
        },
      ],
    });
    await site.page.click('#go');
    expect(await site.names(2000)).toEqual(['juntos']);
    await site.page.waitForTimeout(600);
    await site.page.click('#go');
    expect((await site.names()).sort()).toEqual(['flujo', 'juntos', 'secuencia']);
    await site.go('/otra');
    expect(await site.names()).toContain('vistas');
    await site.close();
  });

  it('page-view con productos sale aunque el <body> todavía no exista', async () => {
    const site = await open({
      before: () => {
        (window as any).dataLayer = [{ product: { id: 'A1' } }];
        const parameters = [{ key: 'item_id', source: 'dataLayer', value: 'product.id', paramType: 'item' }];
        const filters = { pageFilter: { enabled: false, spa: true } };
        const config = {
          id: 'v',
          name: 'view_item',
          eventType: 'ecommerce',
          trigger: 'page-view',
          filters,
          parameters,
        };
        (window as any).trackerQueue = [['register', config]];
      },
    });
    expect(await site.events()).toEqual([{ name: 'view_item', ecommerce: { items: [{ item_id: 'A1' }] } }]);
    await site.close();
  });

  it('cada activador de una combinación respeta su selectorHref', async () => {
    const site = await open({
      pages: { '*': '<a id="x" href="#otro">Otro</a> <a id="w" href="#whatsapp">Escribir</a>' },
      events: [
        {
          id: 'h',
          name: 'contacto',
          eventType: 'custom',
          multiTriggerMode: 'or',
          triggers: [{ id: 'w', trigger: 'click', selector: 'a', selectorHref: '#whatsapp' }],
        },
      ],
    });
    await site.page.click('#x');
    expect(await site.names()).toEqual([]);
    await site.page.click('#w');
    expect(await site.names()).toEqual(['contacto']);
    await site.close();
  });

  it('httpUrlFilter encuentra la respuesta aunque después haya habido otros veinte pedidos', async () => {
    const site = await open({
      api: { '/api/cart': { body: '{"total":55}' }, '/api/ping': { body: '{}' } },
      events: [
        {
          ...click,
          id: 'c',
          name: 'pagar',
          parameters: [param('total', 'httpResponseData', { value: 'total', httpUrlFilter: '/api/cart' })],
        },
      ],
    });
    await site.page.evaluate(async () => {
      await fetch('/api/cart');
      for (let i = 0; i < 20; i++) await fetch('/api/ping');
    });
    await site.page.click('#go');
    expect(await site.events()).toEqual([{ name: 'pagar', total: 55 }]);
    await site.close();
  });

  it('expiresMs vence también lo recordado en la página', async () => {
    const remember = [{ as: 'cupon', source: 'fixed', value: 'x', scope: 'page', expiresMs: 60000 }];
    const site = await open({
      pages: { '*': '<button id="go">Ir</button><button id="b">Leer</button>' },
      events: [
        { ...click, id: 'a', name: 'a', emit: false, remember },
        {
          ...click,
          id: 'b',
          name: 'leer',
          selector: '#b',
          parameters: [param('cupon', 'remembered', { value: 'cupon' })],
        },
      ],
    });
    await site.page.click('#go');
    await site.page.click('#b');
    await site.advance(61_000);
    await site.page.waitForTimeout(600);
    await site.page.click('#b');
    expect(await site.events()).toEqual([{ name: 'leer', cupon: 'x' }, { name: 'leer' }]);
    await site.close();
  });

  it('un valor fijo falso se envía', async () => {
    const parameters = [param('es_nuevo', 'fixed', { value: false }), param('vacio', 'fixed', { value: '' })];
    const site = await open({ events: [{ ...click, id: 'f', name: 'fijo', parameters }] });
    await site.page.click('#go');
    expect(await site.events()).toEqual([{ name: 'fijo', es_nuevo: false }]);
    await site.close();
  });

  it('mover el puntero o el foco dentro del mismo elemento no cuenta otra vez', async () => {
    const parameters = [param('uno', 'generatedId')];
    const on = (trigger: string, selector: string) => ({
      id: trigger,
      name: trigger,
      eventType: 'custom',
      trigger,
      selector,
      parameters,
    });
    const site = await open({
      pages: {
        '*': '<div id="card"><p id="p1">uno</p><p id="p2">dos</p></div><form id="f"><input id="i1"><input id="i2"></form><input id="out">',
      },
      events: [on('mouseover', '#card'), on('focusin', '#f'), on('focusout', '#f')],
    });
    for (const [hover, focus] of [
      ['#p1', '#i1'],
      ['#p2', '#i2'],
      ['#p1', '#i1'],
    ] as const) {
      await site.page.hover(hover);
      await site.page.focus(focus);
      await site.page.waitForTimeout(600);
    }
    expect(await site.names()).toEqual(['mouseover', 'focusin']);
    await site.page.focus('#out');
    await site.page.hover('#out');
    await site.page.hover('#p2');
    expect(await site.names()).toEqual(['mouseover', 'focusin', 'focusout', 'mouseover']);
    await site.close();
  });

  it('visible-time cuenta todas las tarjetas de una lista larga y sigue tras muchas vistas', async () => {
    const parameters = [param('t', 'innerText')];
    const site = await open({
      pages: { '*': '<div id="r"></div>' },
      events: [
        {
          id: 'v',
          name: 'v',
          eventType: 'custom',
          trigger: 'visible-time',
          selector: '.card',
          visibleConfig: { ms: 250 },
          parameters,
        },
      ],
    });
    const last = async (view: number) => {
      await site.page.evaluate((n) => {
        const cards = Array.from({ length: 90 }, (_, i) => `<div class="card" style="height:5px">v${n}c${i}</div>`);
        document.querySelector('#r')!.innerHTML = cards.join('');
      }, view);
      await expect.poll(async () => (await site.events(0)).at(-1)?.t).toBe(`v${view}c89`);
    };
    for (const view of [1, 2, 3, 4]) await last(view);
    expect(await site.names()).toHaveLength(360);
    await site.close();
  });

  it('el texto con el que carga la página y un atributo que queda igual no son un cambio', async () => {
    const attributeChangeConfig = { attribute: 'aria-hidden', value: 'true' };
    const events = [
      { id: 't', name: 'texto', eventType: 'custom', trigger: 'text-change', selector: '#t' },
      {
        id: 'a',
        name: 'atributo',
        eventType: 'custom',
        trigger: 'attribute-change',
        selector: '#a',
        attributeChangeConfig,
      },
    ];
    // Se registran mientras la página todavía se está leyendo.
    const early = `<script>${JSON.stringify(events)}.forEach((e) => tracker.registerEvent(e))</script>`;
    const site = await open({ pages: { '*': `${early}<p id="t">S/ 10</p><div id="a" aria-hidden="true"></div>` } });
    const set = (value: string) =>
      site.page.evaluate((v) => document.querySelector('#a')!.setAttribute('aria-hidden', v), value);
    await set('true');
    expect(await site.names()).toEqual([]);
    await set('false');
    await set('true');
    await site.page.evaluate(() => (document.querySelector('#t')!.textContent = 'S/ 20'));
    expect(await site.names()).toEqual(['atributo', 'texto']);
    await site.close();
  });

  it('httpRequestPayload lee también lo enviado con un Request, y el sitio lo envía completo', async () => {
    const site = await open({
      api: { '/api/pedido': { body: '{"ok":true}' } },
      events: [
        {
          id: 'r',
          name: 'pedido',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/pedido', method: 'POST' },
          parameters: [
            param('plan', 'httpRequestPayload', { value: 'plan' }),
            param('ok', 'httpResponseData', { value: 'ok' }),
          ],
        },
      ],
    });
    const request = site.page.waitForRequest('**/api/pedido');
    await site.page.evaluate(() =>
      fetch(new Request('/api/pedido', { method: 'POST', body: '{"plan":"pro"}' })).then(String)
    );
    expect((await request).postData()).toBe('{"plan":"pro"}');
    expect(await site.events()).toEqual([{ name: 'pedido', plan: 'pro', ok: 'true' }]);
    await site.close();
  });
  it('el evento de un pedido se arma antes de que el sitio procese la respuesta y vacíe lo que se lee', async () => {
    const site = await open({
      api: { '/api/orden': { body: '{}' } },
      events: [
        {
          id: 'o',
          name: 'compra',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/orden' },
          parameters: [param('total', 'localStorage', { value: 'total' })],
        },
      ],
    });
    await site.page.evaluate(async () => {
      localStorage.setItem('total', '99');
      await fetch('/api/orden', { method: 'POST', body: 'x' });
      localStorage.removeItem('total');
    });
    expect(await site.events()).toEqual([{ name: 'compra', total: 99 }]);
    await site.close();
  });
});
