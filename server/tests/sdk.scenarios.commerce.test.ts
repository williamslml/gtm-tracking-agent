/** Comercio y pagos: cada escenario mide lo que debe y no mide lo que no debe. */
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type SiteOptions } from './helpers/sdk-site.js';

const card = (id: string, name: string, price: string) =>
  `<div class="product-card" data-product-id="${id}"><h3 class="name">${name}</h3><span class="price">${price}</span><button class="add">Agregar</button></div>`;
const LIST = `<section id="list"><button id="see">Ver lista</button>${card('A1', 'Taza Azul', 'S/ 1,250.50')}${card('B2', 'Plato', '1.250,50 €')}${card('C3', 'Vaso', '$ 9')}</section>`;
const ITEM = [
  {
    key: 'item_name',
    source: 'innerText',
    elementSelector: '.product-card',
    childSelector: '.name',
    paramType: 'item',
  },
  { key: 'item_id', source: 'data-attribute', value: 'productId', elementSelector: '.product-card', paramType: 'item' },
  { key: 'price', source: 'innerText', elementSelector: '.product-card', childSelector: '.price', paramType: 'item' },
];
const click = (selector: string) => ({ trigger: 'click', selector });
const custom = { eventType: 'custom', parameters: [] };

describe.concurrent('SDK: escenarios de comercio', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => void (browser = await defaultLauncher()), 120_000);
  afterAll(async () => closeBrowser(browser), 120_000);
  const open = (options: SiteOptions) => openSite(browser, options);

  it('una lista envía todos sus productos, con cada formato de precio', async ({ expect }) => {
    const s = await open({
      pages: { '*': LIST },
      events: [{ id: 'l', name: 'view_item_list', eventType: 'ecommerce', ...click('#see'), parameters: ITEM }],
    });
    await s.page.click('#see');
    expect((await s.events())[0].ecommerce.items).toMatchObject([
      { item_id: 'A1', item_name: 'taza azul', price: 1250.5 },
      { item_id: 'B2', item_name: 'plato', price: 1250.5 },
      { item_id: 'C3', item_name: 'vaso', price: 9 },
    ]);
    await s.close();
  });

  it('agregar desde una tarjeta envía solo ese producto', async ({ expect }) => {
    const s = await open({
      pages: { '*': LIST },
      events: [{ id: 'a', name: 'add_to_cart', eventType: 'ecommerce', ...click('.add'), parameters: ITEM }],
    });
    await s.page.click('[data-product-id="B2"] .name');
    expect(await s.events()).toEqual([]);
    await s.page.click('[data-product-id="B2"] .add');
    const [event] = await s.events();
    expect(event.ecommerce.items).toHaveLength(1);
    expect(event.ecommerce.items[0]).toMatchObject({ item_id: 'B2', item_name: 'plato' });
    await s.close();
  });

  it('calcula el total con cantidad, precio y envío', async ({ expect }) => {
    const total = {
      key: 'total',
      source: 'computed',
      operation: 'add',
      operands: [
        {
          source: 'computed',
          operation: 'multiply',
          operands: [
            { source: 'value', targetSelector: '#q' },
            { source: 'innerText', targetSelector: '#p' },
          ],
        },
        { source: 'innerText', targetSelector: '#s' },
      ],
    };
    const s = await open({
      pages: {
        '*': '<input id="q" value="3"><b id="p">S/ 1,250</b><b id="s">S/ 10.50</b><button id="pay">Pagar</button>',
      },
      events: [{ id: 'c', name: 'checkout', eventType: 'custom', ...click('#pay'), parameters: [total] }],
    });
    await s.page.click('#pay');
    expect(await s.events()).toMatchObject([{ total: 3760.5 }]);
    await s.close();
  });

  it('un monto con miles y sin decimales se compara bien', async ({ expect }) => {
    const page = '<b id="t">S/ 1,250</b><b id="m">1.234.567</b><b id="d">0.125</b><button id="go">Ir</button>';
    const when = (selector: string, rule: object) => ({
      value: { source: 'innerText', targetSelector: selector },
      ...rule,
    });
    const s = await open({
      pages: { '*': page },
      events: [
        {
          id: 'si',
          name: 'grande',
          ...custom,
          ...click('#go'),
          when: [when('#t', { atLeast: 1000 }), when('#m', { greaterThan: 1000000 }), when('#d', { lessThan: 1 })],
        },
        { id: 'no', name: 'chico', ...custom, ...click('#go'), when: [when('#t', { lessThan: 1000 })] },
      ],
    });
    await s.page.click('#go');
    expect(await s.names()).toEqual(['grande']);
    await s.close();
  });

  it('un checkout en varias páginas conserva el producto y limpia al terminar', async ({ expect }) => {
    const s = await open({
      path: '/producto',
      pages: { '/producto': `${card('A1', 'Taza', '$ 5')}`, '/pago': '<button id="pay">Pagar</button>' },
      events: [
        {
          id: 'a',
          name: 'add_to_cart',
          eventType: 'custom',
          ...click('.add'),
          parameters: [],
          remember: [{ as: 'producto', source: 'innerText', elementSelector: '.product-card', childSelector: '.name' }],
        },
        {
          id: 'p',
          name: 'purchase',
          eventType: 'custom',
          ...click('#pay'),
          when: [{ value: { remembered: 'producto' }, exists: true }],
          parameters: [{ key: 'item_name', source: 'remembered', value: 'producto' }],
          cleanup: { forget: 'all' },
        },
      ],
    });
    await s.page.click('.add');
    await s.go('/pago');
    await s.page.click('#pay');
    expect(await s.events()).toMatchObject([{ name: 'purchase', item_name: 'taza' }]);
    await s.page.waitForTimeout(600);
    await s.page.click('#pay');
    expect(await s.names()).toEqual(['purchase']);
    expect(await s.reasons('p')).toEqual(['emitted', 'when']);
    await s.close();
  });

  it('storageConfigs pasa un dato a otra página', async ({ expect }) => {
    const s = await open({
      path: '/uno',
      pages: { '/uno': '<button id="go" data-plan="pro">Ir</button>', '/dos': '<button id="end">Fin</button>' },
      events: [
        {
          id: 'g',
          name: 'plan',
          eventType: 'custom',
          ...click('#go'),
          parameters: [{ id: 'plan', key: 'plan', source: 'data-attribute', value: 'plan' }],
          storageConfigs: [{ storageType: 'sessionStorage', key: 'elegido', parameterIds: ['plan'] }],
        },
        {
          id: 'e',
          name: 'fin',
          eventType: 'custom',
          ...click('#end'),
          parameters: [{ key: 'plan', source: 'sessionStorage', value: 'elegido', capturedValue: 'plan' }],
        },
      ],
    });
    await s.page.click('#go');
    await s.go('/dos');
    await s.page.click('#end');
    expect(await s.events()).toMatchObject([{ name: 'fin', plan: 'pro' }]);
    await s.close();
  });

  it('la compra se mide con la respuesta del servidor; un rechazo no cuenta', async ({ expect }) => {
    const s = await open({
      pages: {
        '*': "<button id=\"ok\" onclick=\"fetch('/api/orden',{method:'POST',body:'{}'})\">Ok</button><button id=\"bad\" onclick=\"fetch('/api/mala',{method:'POST',body:'{}'})\">Mal</button>",
      },
      api: {
        '/api/orden': { status: 201, body: '{"order":{"id":"00123","total":59.9}}' },
        '/api/mala': { status: 402, body: '{"order":{"id":"9"}}' },
      },
      events: [
        {
          id: 'o',
          name: 'purchase',
          eventType: 'ecommerce',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/', method: 'POST', statusCodes: [200, 201] },
          parameters: [
            { key: 'transaction_id', source: 'httpResponseData', value: 'order.id', paramType: 'ecommerce' },
            { key: 'value', source: 'httpResponseData', value: 'order.total', paramType: 'ecommerce' },
          ],
        },
      ],
    });
    await s.page.click('#bad');
    expect(await s.events()).toEqual([]);
    await s.page.click('#ok');
    expect(await s.events()).toMatchObject([{ ecommerce: { transaction_id: '00123', value: 59.9 } }]);
    await s.close();
  });

  it('dos pagos abiertos se distinguen por su monto, y el que vence avisa una vez', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<input id="m" value="20"><button id="pay">Pagar</button>' },
      before: () => void (localStorage.getItem('wallet') ?? localStorage.setItem('wallet', '{"balance":100}')),
      events: [
        {
          id: 'f',
          name: 'pago_ok',
          eventType: 'custom',
          within: 60000,
          otherwise: { name: 'pago_vencido' },
          parameters: [{ key: 'monto', source: 'remembered', value: 'monto' }],
          steps: [
            { ...click('#pay'), remember: [{ as: 'monto', source: 'value', targetSelector: '#m' }] },
            {
              trigger: 'storage-change',
              storageChangeConfig: {
                storageType: 'localStorage',
                key: 'wallet',
                path: 'balance',
                direction: 'increase',
              },
              when: [{ value: { source: 'storageChangeDelta' }, near: { remembered: 'monto' }, tolerance: 1 }],
            },
          ],
        },
      ],
    });
    await s.page.click('#pay');
    await s.page.waitForTimeout(600);
    await s.page.fill('#m', '50');
    await s.page.click('#pay');
    await s.set('wallet', { balance: 105 });
    expect(await s.events()).toEqual([]);
    await s.set('wallet', { balance: 154.5 });
    expect(await s.events()).toMatchObject([{ name: 'pago_ok', monto: 50 }]);
    await s.page.waitForTimeout(600);
    await s.page.fill('#m', '70');
    await s.page.click('#pay');
    await s.advance(61000);
    await s.advance(61000);
    expect(await s.events()).toMatchObject([{ name: 'pago_ok' }, { name: 'pago_vencido', monto: 70 }]);
    await s.close();
  });

  it('abandono de carrito: avisa si nadie llega al final, y no si llega', async ({ expect }) => {
    const flow = {
      id: 'c',
      name: 'completo',
      eventType: 'custom',
      parameters: [],
      within: 1800000,
      otherwise: { name: 'cart_abandoned' },
      steps: [
        { ...click('.add'), remember: [{ as: 'item', source: 'fixed', value: 'taza' }] },
        { trigger: 'page-view', filters: { pageFilter: { enabled: true, paths: ['/gracias'], matchType: 'exact' } } },
      ],
    };
    const pages = { '/gracias': 'Gracias', '*': card('A', 'Taza', '1') };
    const left = await open({ pages, events: [flow] });
    await left.page.click('.add');
    await left.go('/otra');
    await left.advance(1900000);
    expect(await left.events()).toMatchObject([{ name: 'cart_abandoned', item: 'taza' }]);
    await left.close();
    const done = await open({ pages, events: [flow] });
    await done.page.click('.add');
    await done.go('/gracias');
    await done.advance(1900000);
    expect(await done.names()).toEqual(['completo']);
    await done.close();
  });

  it('un cupón se limpia, se traduce y se redondea', async ({ expect }) => {
    const text = (transform: object[]) => ({ source: 'innerText', targetSelector: '#c', transform });
    const s = await open({
      pages: { '*': '<p id="c">Cupón: VERANO-20 (10.456)</p><button id="go">Usar</button>' },
      events: [
        {
          id: 'k',
          name: 'cupon',
          eventType: 'custom',
          ...click('#go'),
          parameters: [
            { key: 'coupon', ...text([{ extract: '([A-Z]+-\\d+)' }]) },
            {
              key: 'campaign',
              ...text([{ extract: '([A-Z]+)-\\d+' }, { map: { verano: 'temporada' }, otherwise: 'otra' }]),
            },
            { key: 'off', ...text([{ extract: '-(\\d+)' }, { number: true }]) },
            { key: 'nothing', ...text([{ extract: 'NAVIDAD-(\\d+)' }]), default: 'sin cupon' },
          ],
        },
      ],
    });
    await s.page.click('#go');
    expect(await s.events()).toMatchObject([
      { coupon: 'VERANO-20', campaign: 'temporada', off: 20, nothing: 'sin cupon' },
    ]);
    await s.close();
  });

  it('una compra cuenta una vez por sesión aunque se recargue la página', async ({ expect }) => {
    const s = await open({
      path: '/gracias',
      pages: { '*': 'Gracias' },
      events: [{ id: 'p', name: 'purchase', ...custom, trigger: 'page-view', frequency: { max: 1, per: 'session' } }],
    });
    expect(await s.names()).toEqual(['purchase']);
    await s.page.reload();
    expect(await s.names()).toEqual([]);
    expect(await s.reasons('p')).toEqual(['frequency']);
    await s.close();
  });

  it('un doble clic cuenta una vez, y duplicateConfig alarga la espera', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<button id="a">A</button><button id="b">B</button>' },
      events: [
        { id: 'a', name: 'uno', ...custom, ...click('#a') },
        {
          id: 'b',
          name: 'dos',
          ...custom,
          ...click('#b'),
          duplicateConfig: { enabled: true, timeout: 60000, persistence: 'sessionStorage' },
        },
      ],
    });
    await s.page.dblclick('#a');
    await s.page.click('#b');
    await s.page.waitForTimeout(2200);
    await s.page.click('#a');
    await s.page.click('#b');
    expect(await s.names()).toEqual(['uno', 'dos', 'uno']);
    await s.page.reload();
    await s.page.click('#b');
    expect(await s.names()).toEqual([]);
    await s.close();
  });

  it('identificador propio y alternativas cuando el sitio no trae el dato', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<p id="n">Caja</p><button id="go">Ir</button>' },
      events: [
        {
          id: 'g',
          name: 'pedido',
          eventType: 'custom',
          ...click('#go'),
          parameters: [
            { key: 'order_id', source: 'generatedId', value: 'ord_' },
            {
              key: 'item',
              source: 'sessionStorage',
              value: 'nada',
              fallbacks: [
                { source: 'cookie', value: 'tampoco' },
                { source: 'innerText', targetSelector: '#n' },
              ],
            },
          ],
        },
      ],
    });
    await s.page.click('#go');
    await s.page.waitForTimeout(600);
    await s.page.click('#go');
    const found = await s.events();
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ item: 'caja', order_id: expect.stringMatching(/^ord_/) });
    expect(found[0].order_id).not.toBe(found[1].order_id);
    await s.close();
  });

  it('el mismo evento con dos variantes: sale una sola', async ({ expect }) => {
    const width = (rule: object) => [{ value: { source: 'viewportWidth' }, ...rule }];
    const variant = (id: string, kind: string, rule: object) => ({
      id,
      name: 'menu',
      eventType: 'custom',
      ...click('#go'),
      when: width(rule),
      parameters: [{ key: 'variant', source: 'fixed', value: kind }],
    });
    const s = await open({
      pages: { '*': '<button id="go">Menú</button>' },
      events: [variant('m', 'movil', { lessThan: 768 }), variant('e', 'escritorio', { atLeast: 768 })],
    });
    await s.page.click('#go');
    await s.page.setViewportSize({ width: 390, height: 800 });
    await s.page.waitForTimeout(600);
    await s.page.click('#go');
    expect(await s.events()).toMatchObject([{ variant: 'escritorio' }, { variant: 'movil' }]);
    await s.close();
  });

  it('un reset dentro de un paso cierra los intentos anteriores y sigue con el nuevo', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<button id="a">Empezar</button><button id="b">Seguir</button>' },
      events: [
        {
          id: 'r',
          name: 'listo',
          eventType: 'custom',
          within: 60000,
          otherwise: { name: 'vencido' },
          parameters: [],
          steps: [{ ...click('#a'), cleanup: { reset: 'self' } }, click('#b')],
        },
      ],
    });
    await s.page.click('#a');
    await s.page.waitForTimeout(600);
    await s.page.click('#a');
    await s.advance(61000);
    expect(await s.names()).toEqual(['vencido']);
    await s.page.waitForTimeout(600);
    await s.page.click('#a');
    await s.page.click('#b');
    expect(await s.names()).toEqual(['vencido', 'listo']);
    await s.close();
  });
});
