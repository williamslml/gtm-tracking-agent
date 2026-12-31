// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
/** Datos: qué se lee, cómo se limpia y qué nunca sale en claro. */
import { createHash } from 'node:crypto';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type SiteOptions } from './helpers/sdk-site.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const click = { eventType: 'custom', trigger: 'click', selector: '#go' };
const param = (key: string, source: string, rest: object = {}) => ({ key, source, ...rest });

describe('SDK - datos', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  const open = (options: Partial<SiteOptions>) =>
    openSite(browser, { pages: { '*': '<button id="go">Ir</button>' }, ...options });
  /** Lo que llega a la capa de datos tras llamar a `track` con esos datos, evaluados en la página. */
  const track = async (expression: string) => {
    const site = await open({});
    await site.page.evaluate(`window.tracker.track('prueba', ${expression})`);
    const [event] = await site.events(0);
    await site.close();
    return event;
  };

  it('un dato que no se encuentra en un formulario, una página o un mensaje sale vacío, nunca el cuerpo entero', async () => {
    const site = await open({
      api: { '/api/alta': { body: '<html>clave=secreta-9</html>' } },
      events: [
        {
          id: 'alta',
          name: 'alta',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/alta', captureResponse: true },
          parameters: [
            param('plan', 'httpRequestPayload', { value: 'plan' }),
            param('falta', 'httpRequestPayload', { value: 'otro' }),
            param('respuesta', 'httpResponseData', { value: 'total' }),
          ],
        },
        {
          id: 'json',
          name: 'json',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/json' },
          parameters: [param('plan', 'httpRequestPayload', { value: 'datos.plan' })],
        },
        {
          id: 'mensaje',
          name: 'mensaje',
          eventType: 'custom',
          trigger: 'postmessage',
          parameters: [param('monto', 'postMessageData', { value: 'monto' })],
        },
      ],
    });
    await site.page.evaluate(async () => {
      await fetch('/api/alta', { method: 'POST', body: 'plan=Pro+Anual&clave=secreta-9' });
      const form = new FormData();
      form.set('plan', 'Pro Mensual');
      form.set('clave', 'secreta-9');
      form.set('otro', new Blob(['secreta-9']));
      await fetch('/api/alta', { method: 'POST', body: form });
      await fetch('/api/alta', {
        method: 'POST',
        body: new URLSearchParams({ plan: 'Pro Semanal', clave: 'secreta-9' }),
      });
      await fetch('/api/json', { method: 'POST', body: '{"datos":{"plan":"basico"},"clave":"secreta-9"}' });
      window.postMessage('texto con secreta-9', '*');
    });
    const events = await site.events();
    expect(events.map(({ name, plan }) => [name, plan])).toEqual([
      ['alta', 'pro anual'],
      ['alta', 'pro mensual'],
      ['alta', 'pro semanal'],
      ['json', 'basico'],
      ['mensaje', undefined],
    ]);
    expect(JSON.stringify(events)).not.toContain('secreta');
    await site.close();
  });

  it('sin camino, el cuerpo de un pedido, una respuesta o un mensaje sale vacío', async () => {
    const todo = (source: string) => [param('sin', source), param('punto', source, { value: '.' })];
    const site = await open({
      api: { '/api/login': { body: '{"token":"secreta-9"}' } },
      events: [
        {
          id: 'login',
          name: 'login',
          eventType: 'custom',
          trigger: 'http-request',
          xhrConfig: { endpoint: '/api/login', captureResponse: true },
          parameters: [
            ...todo('httpRequestPayload'),
            ...todo('httpResponseData').map((p) => ({ ...p, key: `r_${p.key}` })),
          ],
        },
        {
          id: 'aviso',
          name: 'aviso',
          eventType: 'custom',
          trigger: 'postmessage',
          parameters: todo('postMessageData'),
        },
      ],
    });
    await site.page.evaluate(async () => {
      await fetch('/api/login', { method: 'POST', body: 'user=ana@x.com&password=secreta-9' });
      await fetch('/api/login', { method: 'POST', body: '{"password":"secreta-9"}' });
      window.postMessage('{"password":"secreta-9"}', '*');
      window.postMessage('<clave>secreta-9</clave>', '*');
      window.postMessage('ana@x.com secreta-9', '*');
      await fetch('/api/login', { method: 'POST', body: `nota\n${'secreta-9 '.repeat(12)}` });
    });
    const events = await site.events();
    expect(events.map((event) => event.name)).toContain('aviso');
    expect(events.map((event) => event.name)).toContain('login');
    expect(JSON.stringify(events)).not.toContain('secreta');
    await site.close();
  });

  it('sin camino, un mensaje que es solo un número se envía, como en la versión publicada', async () => {
    const site = await open({
      events: [
        {
          id: 'aviso',
          name: 'aviso',
          eventType: 'custom',
          trigger: 'postmessage',
          parameters: [param('dato', 'postMessageData')],
        },
      ],
    });
    await site.page.evaluate(() => window.postMessage(42, '*'));
    const [event] = await site.events();
    expect(String(event?.dato)).toBe('42');
    await site.close();
  });

  it('una palabra que coincide con un código de moneda no se descarta', async () => {
    expect(await track("{ a: 'Cup', b: 'Pen', c: 'Try', d: 'Ron', e: 'PEN', f: 'S/', g: 'Bs.' }")).toEqual({
      name: 'prueba',
      a: 'cup',
      b: 'pen',
      c: 'try',
      d: 'ron',
    });
  });

  it('`capturedValue` sobre un texto que no es JSON lee el texto simple, y nunca uno que puede traer más datos', async () => {
    const token = `eyJhbGciOiJIUzI1NiJ9.${'eyJlbWFpbCI6ImFuYUBjb3JyZW8ucGUifQ'.repeat(3)}.firma`;
    const saved: Record<string, string> = {
      json: '{"plan":"Oro"}',
      simple: 'Plan Básico',
      monto: 'S/ 1,250.50',
      correo: 'ana@correo.pe',
      formulario: 'email=ana&plan=pro',
      cortado: '{"plan":"pro","nombre":"Ana',
      cookie_express: 'j:{"plan":"pro","nombre":"Ana"}',
      token,
    };
    const site = await open({
      events: [
        {
          id: 'x',
          name: 'x',
          ...click,
          parameters: Object.keys(saved).flatMap((key) => [
            param(key, 'localStorage', { value: key, capturedValue: 'plan' }),
            param(`c_${key}`, 'cookie', { value: key, capturedValue: 'plan' }),
          ]),
        },
      ],
    });
    await site.page.evaluate((all) => {
      for (const [key, value] of Object.entries(all)) {
        localStorage.setItem(key, value);
        document.cookie = `${key}=${encodeURIComponent(value)}`;
      }
    }, saved);
    await site.page.click('#go');
    expect(await site.events()).toEqual([
      {
        name: 'x',
        json: 'oro',
        c_json: 'oro',
        simple: 'plan basico',
        c_simple: 'plan basico',
        monto: 1250.5,
        c_monto: 1250.5,
      },
    ]);
    await site.close();
  });

  it('user_id sale cifrado en cualquier lugar, y lo demás bajo una clave con «id» llega igual que antes', async () => {
    const hash = sha256('ana@correo.com');
    const event = await track(`{
      identity: { userId: ' Ana@Correo.com ', fullName: 'Ana María', creado: new Date(0) },
      contents: [{ user_id: 'ana@correo.com', id: 'SKU-Ab', quantity: 2, item_price: '10' }],
      content_ids: ['SKU-Ab', 'Ñ-1'],
      video: { user_id: { crudo: 'ana@correo.com' } },
      provider: { toJSON: () => ({ userId: 'ana@correo.com', plan: 'Pro' }) },
      item_id: 'SKU-Ab',
    }`);
    expect(event).toMatchObject({
      identity: { userId: hash, fullName: 'Ana María' },
      contents: [{ user_id: hash, id: 'SKU-Ab', quantity: 2, item_price: '10' }],
      content_ids: ['SKU-Ab', 'Ñ-1'],
      provider: { userId: hash, plan: 'Pro' },
      item_id: 'SKU-Ab',
    });
    expect(event.identity.creado).toBeTruthy();
    expect(JSON.stringify(event).toLowerCase()).not.toContain('correo.com');
  });

  it('un texto con saltos de línea, espacios dobles o una moneda en medio llega completo', async () => {
    expect(
      await track(
        "{ boton: 'Comprar\\nahora', doble: 'Plan  anual', pago: 'Paga en USD o soles', solo: 'USD', signo: '$', cifra: 'Plan 20\\nGB' }"
      )
    ).toEqual({
      name: 'prueba',
      boton: 'comprar ahora',
      doble: 'plan anual',
      pago: 'paga en usd o soles',
      cifra: 'plan 20 gb',
    });
  });

  it('antes de cada evento limpia los datos del anterior, y corta un texto en 500 caracteres', async () => {
    const site = await open({});
    const layer = await site.page.evaluate(() => {
      const { tracker, dataLayer } = window as unknown as {
        tracker: Record<string, (...args: unknown[]) => void>;
        dataLayer: unknown[];
      };
      dataLayer.length = 0;
      tracker.ecommerce!('uno', { t: 'a'.repeat(600) }, { value: 5 });
      tracker.track!('dos', { x: 'b' });
      return dataLayer;
    });
    expect(layer).toEqual([
      { event_data: null, ecommerce: null },
      { event: 'ecommerce.track', event_name: 'uno', event_data: { t: 'a'.repeat(500) }, ecommerce: { value: 5 } },
      { event_data: null },
      { event: 'custom.track', event_name: 'dos', event_data: { x: 'b' } },
    ]);
    await site.close();
  });

  it('un objeto usado dos veces sale dos veces, y un ciclo se corta', async () => {
    const event = await track(`(() => {
      const plan = { nombre: 'pro' };
      const ciclo = { nombre: 'a' };
      ciclo.propio = ciclo;
      return { elegido: plan, sugerido: plan, lista: [plan, plan], ciclo };
    })()`);
    const plan = { nombre: 'pro' };
    expect(event).toEqual({
      name: 'prueba',
      elegido: plan,
      sugerido: plan,
      lista: [plan, plan],
      ciclo: { nombre: 'a' },
    });
  });

  it('un modelo con muchas referencias cruzadas se envía, sin multiplicar su tamaño', async () => {
    const event = await track(`(() => {
      const products = Array.from({ length: 60 }, (_, i) => ({ sku: 'P' + i, price: i + 1 }));
      products.forEach((p, i) => { p.related = Array.from({ length: 15 }, (_, j) => products[(i * 7 + j * 3 + 1) % 60]); });
      return { product: products[0], plan: 'Oro' };
    })()`);
    expect(event).toMatchObject({ plan: 'oro', product: { sku: 'P0', related: [{ sku: 'P1' }] } });
  });

  it('lee los montos con la moneda del país en cuentas, condiciones y `number`', async () => {
    const cases: Array<[string, number | undefined]> = [
      ['S/. 20.50', 20.5],
      ['S/. 20', 20],
      ['S/.1,250.50', 1250.5],
      ['Bs. 100', 100],
      ['Q.75', 75],
      ['S/ 1,250.50', 1250.5],
      ['1.234.567', 1234567],
      ['1,250', 1250],
      ['0.125', 0.13],
      ['.5', 0.5],
      ['$.50', 0.5],
      ['-3.5', -3.5],
      ['20 Bs.', 20],
      ['gratis', undefined],
    ];
    const site = await open({
      events: [
        {
          ...click,
          id: 'm',
          name: 'montos',
          parameters: cases.map(([value], i) => param(`m${i}`, 'fixed', { value, transform: [{ round: 2 }] })),
        },
        { ...click, id: 'caro', name: 'caro', when: [{ value: 'S/. 20.50', atLeast: 1000 }] },
        { ...click, id: 'barato', name: 'barato', when: [{ value: 'S/. 20.50', atMost: 21 }] },
      ],
    });
    await site.page.click('#go');
    const [amounts, ...rest] = await site.events();
    expect(cases.map(([value], i) => [value, amounts[`m${i}`]])).toEqual(cases);
    expect(rest.map(({ name }) => name)).toEqual(['barato']);
    await site.close();
  });

  it('un dato que no se puede enviar no lanza errores en el código del sitio', async () => {
    const site = await open({});
    const failed = await site.page.evaluate(`(() => {
      const ciclo = { id: 1 };
      ciclo.valid = ciclo;
      const roto = { get monto() { throw new Error('roto'); } };
      const errors = [];
      for (const data of [{ monto: 12n, order_id: 34n, contents: [{ id: 56n }] }, { ciclo, valid: ciclo }, roto]) {
        try { window.tracker.track('compra', data); window.tracker.ecommerce('compra_eco', {}, data); }
        catch (error) { errors.push(String(error)); }
      }
      return errors;
    })()`);
    expect(failed).toEqual([]);
    const events = await site.events(0);
    expect(events[0]).toEqual({ name: 'compra', monto: 12, order_id: '34', contents: [{ id: '56' }] });
    expect(events).toHaveLength(4);
    await site.close();
  });

  it('una fecha, una hora, un rango o varios precios no se convierten en un número', async () => {
    const texts = [
      '2026-12-30',
      '30/12/2026',
      '10:30',
      '18-25',
      '18 – 25',
      '1/2',
      '100, 200',
      '1,299.00 999.00',
      '19 99',
    ];
    const numbers: Array<[string, number]> = [
      ['1 234,56', 1234.56],
      ['1\u00a0234\u00a0567', 1234567],
      ["1'234.50", 1234.5],
      ['19 .99', 19.99],
      ['19.\n99', 19.99],
      ['(20)', 20],
      ['+15 %', 15],
      ['$ 1.299,00', 1299],
      ['10 000', 10000],
    ];
    const event = await track(
      JSON.stringify({
        ...Object.fromEntries(texts.map((text, i) => [`t${i}`, text])),
        ...Object.fromEntries(numbers.map(([text], i) => [`n${i}`, text])),
      })
    );
    expect(texts.map((_, i) => typeof event[`t${i}`])).toEqual(texts.map(() => 'string'));
    expect([event.t0, event.t2, event.t5]).toEqual(['2026-12-30', '10:30', '1/2']);
    expect(numbers.map(([text], i) => [text, event[`n${i}`]])).toEqual(numbers);
  });

  it('storageConfigs guarda y lee entero un valor con punto y coma en una cookie', async () => {
    const site = await open({
      pages: { '*': '<button id="go" data-a="100% real; x=1" data-b="simple 50%">Ir</button>' },
      events: [
        {
          ...click,
          id: 'g',
          name: 'guarda',
          parameters: [param('a', 'data-attribute', { value: 'a' }), param('b', 'data-attribute', { value: 'b' })],
          storageConfigs: [
            { storageType: 'cookie', key: 'uno', parameterIds: ['a'] },
            { storageType: 'cookie', key: 'dos', parameterIds: ['b'] },
          ],
        },
        {
          id: 'l',
          name: 'lee',
          eventType: 'custom',
          trigger: 'postmessage',
          parameters: [param('uno', 'cookie', { value: 'uno' }), param('dos', 'cookie', { value: 'dos' })],
        },
      ],
    });
    await site.page.click('#go');
    await site.page.evaluate(() => window.postMessage('ya', '*'));
    expect((await site.events())[1]).toEqual({ name: 'lee', uno: '100% real x=1', dos: 'simple 50%' });
    // Lo que no necesita protección se guarda igual que antes: el sitio puede estar leyéndolo.
    expect(await site.page.evaluate(() => document.cookie)).toContain('dos=simple 50%');
    await site.close();
  });
});
