/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Page } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

/**
 * Bloques generales del SDK: pasos, condiciones, memoria, cálculo, tiempo, frecuencia y limpieza.
 * Ninguno conoce un caso concreto: cada prueba arma un evento distinto combinándolos.
 */
const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const ORIGIN = 'http://127.0.0.1:51996';
const HTML = `<!doctype html><html><head><title>Planes</title><meta name="plan-tier" content="gold">
<script>if (!localStorage.getItem('user')) localStorage.setItem('user', JSON.stringify({ balance: 10 })); window.app = { user: { tier: 'vip' }, secret: function () { return 'no'; } }; window.dataLayer = [{ event: 'cart', cart: { total: 120 } }];</script></head><body>
<input id="amount" value="50"><select id="method"><option value="c">Tarjeta</option><option value="y" selected>Yape</option></select>
<input type="checkbox" id="terms" checked><button id="pay" data-kind="primary" aria-expanded="false">Pagar</button>
<button id="login">Entrar</button><button id="logout">Salir</button><button id="other">Otro</button>
<dl><dt>Costo total</dt><dd>S/ 1,250.50</dd></dl>
<ul><li class="item">a</li><li class="item">b</li><li class="item">c</li></ul><p id="status">pendiente</p><div id="banner">promo</div>
</body></html>`;

describe('SDK - bloques generales', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  interface Opened {
    page: Page;
    register: (...configs: object[]) => Promise<void>;
    events: () => Promise<any[]>;
    credit: (balance: number) => Promise<void>;
    advance: (ms: number) => Promise<void>;
    close: () => Promise<void>;
  }
  async function open(...configs: object[]): Promise<Opened> {
    const page = await (await browser.newContext()).newPage();
    await page.route(
      (url) => url.origin === ORIGIN,
      (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML })
    );
    await page.addInitScript({ path: SDK_PATH });
    await page.goto(`${ORIGIN}/planes/pro?plan=anual`);
    const register = (...list: object[]) =>
      page.evaluate((items) => items.forEach((item) => (window as any).tracker.registerEvent(item)), list);
    await register(...configs);
    return {
      page,
      register,
      events: async () => {
        await page.waitForTimeout(350);
        return page.evaluate(() =>
          (window as any).dataLayer
            .filter((entry: any) => /\.track$/.test(entry.event))
            .map((entry: any) => ({ name: entry.event_name, ...(entry.event_data ?? {}) }))
        );
      },
      credit: (balance) =>
        page.evaluate((value) => localStorage.setItem('user', JSON.stringify({ balance: value })), balance),
      advance: (ms) => page.evaluate((value) => (window as any).tracker.advanceTime(value), ms),
      close: () => page.context().close(),
    };
  }
  const BALANCE_UP = {
    trigger: 'storage-change',
    storageChangeConfig: { storageType: 'localStorage', key: 'user', path: 'balance', direction: 'increase' },
  };
  const click = (selector: string) => ({ trigger: 'click', selector });

  describe('pasos', () => {
    const FLOW = {
      id: 'pago',
      name: 'pago_ok',
      eventType: 'custom',
      steps: [
        {
          ...click('#pay'),
          remember: [
            { as: 'monto', source: 'value', targetSelector: '#amount' },
            { as: 'metodo', source: 'selectedText', targetSelector: '#method' },
          ],
        },
        {
          ...BALANCE_UP,
          when: [{ value: { source: 'storageChangeDelta' }, near: { remembered: 'monto' }, tolerance: 3 }],
        },
      ],
      within: 600000,
      otherwise: { name: 'pago_vencido' },
      parameters: [
        { key: 'value', source: 'storageChangeDelta' },
        { key: 'payment_method', source: 'remembered', value: 'metodo' },
        { key: 'seconds', source: 'computed', operation: 'divide', operands: [{ source: 'flowElapsedMs' }, 1000] },
      ],
    };

    it('el evento sale al cumplirse el último paso, con lo que recordó el primero', async () => {
      const site = await open(FLOW);
      await site.credit(60);
      expect(await site.events()).toEqual([]);
      await site.page.click('#pay');
      expect(await site.events()).toEqual([]);
      await site.credit(111.5);
      expect(await site.events()).toMatchObject([{ name: 'pago_ok', value: 51.5, payment_method: 'yape' }]);
      // El recorrido quedó cerrado: otro cambio no vuelve a contar.
      await site.credit(300);
      expect(await site.events()).toHaveLength(1);
      await site.close();
    }, 120_000);

    it('la condición de un paso usa lo recordado: si no coincide, el recorrido sigue esperando', async () => {
      const site = await open(FLOW);
      await site.page.click('#pay');
      await site.credit(17);
      expect(await site.events()).toEqual([]);
      await site.credit(67);
      expect(await site.events()).toMatchObject([{ name: 'pago_ok', value: 50 }]);
      await site.close();
    }, 120_000);

    it('el recorrido sobrevive a un cambio de página', async () => {
      const site = await open(FLOW);
      await site.page.click('#pay');
      await site.page.goto(`${ORIGIN}/gracias`);
      await site.register(FLOW);
      await site.credit(60);
      expect(await site.events()).toMatchObject([{ name: 'pago_ok', value: 50, payment_method: 'yape' }]);
      await site.close();
    }, 120_000);

    it('si vence sin terminar, sale el evento de otherwise con lo recordado, una sola vez', async () => {
      const site = await open(FLOW);
      await site.page.click('#pay');
      await site.advance(600001);
      expect(await site.events()).toMatchObject([{ name: 'pago_vencido', monto: 50, metodo: 'yape' }]);
      await site.advance(600001);
      await site.credit(60);
      expect(await site.events()).toHaveLength(1);
      await site.close();
    }, 120_000);

    it('tres pasos de distinto tipo, con parámetros propios en otherwise', async () => {
      const site = await open({
        id: 'tres',
        name: 'flujo_completo',
        eventType: 'custom',
        steps: [
          click('#login'),
          {
            trigger: 'attribute-change',
            selector: '#pay',
            attributeChangeConfig: { attribute: 'aria-expanded', value: 'true' },
          },
          click('#pay'),
        ],
        within: 5000,
        otherwise: { name: 'flujo_abandonado', parameters: [{ key: 'section', source: 'pathSegment', value: 0 }] },
        parameters: [],
      });
      await site.page.click('#pay');
      await site.page.click('#login');
      await site.page.click('#pay');
      expect(await site.events()).toEqual([]);
      await site.page.evaluate(() => document.getElementById('pay')!.setAttribute('aria-expanded', 'true'));
      // El SDK ignora un segundo clic sobre lo mismo en medio segundo.
      await site.page.waitForTimeout(600);
      await site.page.click('#pay');
      expect(await site.events()).toMatchObject([{ name: 'flujo_completo' }]);
      await site.page.waitForTimeout(600);
      await site.page.click('#login');
      await site.advance(5001);
      expect(await site.events()).toMatchObject([
        { name: 'flujo_completo' },
        { name: 'flujo_abandonado', section: 'planes' },
      ]);
      await site.close();
    }, 120_000);
  });

  describe('condiciones', () => {
    const when = (...conditions: object[]) => ({
      id: 'c',
      name: 'cond',
      eventType: 'custom',
      ...click('#pay'),
      when: conditions,
      parameters: [],
    });
    it.each<[string, object[], boolean]>([
      [
        'igual, sin importar mayúsculas ni tildes',
        [{ value: { source: 'selectedText', targetSelector: '#method' }, equals: 'YAPE' }],
        true,
      ],
      ['distinto', [{ value: { source: 'selectedText', targetSelector: '#method' }, notEquals: 'yape' }], false],
      [
        'contiene y coincide con un patrón',
        [{ value: { source: 'pagePath' }, contains: '/planes', matches: '^/planes/\\w+$' }],
        true,
      ],
      ['uno de varios', [{ value: { source: 'urlParam', value: 'plan' }, oneOf: ['mensual', 'anual'] }], true],
      [
        'mayor y menor, con números escritos como texto',
        [{ value: { source: 'labelValue', value: 'Costo total' }, greaterThan: 1000, atMost: 1250.5 }],
        true,
      ],
      [
        'existe y no existe',
        [
          { value: { source: 'urlParam', value: 'cupon' }, exists: false },
          { value: { source: 'meta', value: 'plan-tier' }, exists: true },
        ],
        true,
      ],
      [
        'todas tienen que cumplirse',
        [
          { value: { source: 'checked', targetSelector: '#terms' }, equals: 'true' },
          { value: { source: 'count', value: '.item' }, atLeast: 4 },
        ],
        false,
      ],
      [
        'any alcanza con una, y not la invierte',
        [
          {
            any: [
              { value: 1, equals: 2 },
              { not: { value: { source: 'windowVariable', value: 'app.user.tier' }, equals: 'free' } },
            ],
          },
        ],
        true,
      ],
      [
        'compara con otra fuente',
        [
          {
            value: { source: 'value', targetSelector: '#amount' },
            lessThan: { source: 'dataLayer', value: 'cart.total' },
          },
        ],
        true,
      ],
    ])(
      '%s',
      async (_name, conditions, passes) => {
        const site = await open(when(...conditions));
        await site.page.click('#pay');
        expect(await site.events()).toHaveLength(passes ? 1 : 0);
        await site.close();
      },
      120_000
    );
  });

  describe('memoria y limpieza', () => {
    it('un evento recuerda un dato para otro, y un contador deja medir la tercera vez', async () => {
      const site = await open(
        {
          id: 'guardar',
          name: 'no_se_envia',
          eventType: 'custom',
          emit: false,
          ...click('#other'),
          remember: [{ as: 'origen', source: 'pageTitle', scope: 'session' }],
        },
        {
          id: 'cuenta',
          name: 'no_se_envia',
          eventType: 'custom',
          emit: false,
          ...click('#login'),
          remember: [{ as: 'intentos', increment: 1, scope: 'session' }],
        },
        {
          id: 'tercero',
          name: 'login_tercer_intento',
          eventType: 'custom',
          ...click('#login'),
          when: [{ value: { remembered: 'intentos' }, equals: 3 }],
          parameters: [
            { key: 'origen', source: 'remembered', value: 'origen' },
            { key: 'attempts', source: 'remembered', value: 'intentos' },
          ],
        }
      );
      await site.page.click('#other');
      for (let index = 0; index < 4; index++) {
        await site.page.click('#login');
        await site.page.waitForTimeout(600);
      }
      expect(await site.events()).toMatchObject([{ name: 'login_tercer_intento', origen: 'planes', attempts: 3 }]);
      await site.close();
    }, 120_000);

    it('cleanup olvida datos, reinicia flujos y quita lo que guardó el sitio', async () => {
      const flow = {
        id: 'f',
        name: 'flujo',
        eventType: 'custom',
        steps: [click('#pay'), click('#other')],
        parameters: [],
      };
      const site = await open(
        flow,
        {
          id: 'recordar',
          name: 'x',
          eventType: 'custom',
          emit: false,
          ...click('#login'),
          remember: [{ as: 'dato', source: 'fixed', value: 'guardado' }],
        },
        {
          id: 'salir',
          name: 'logout',
          eventType: 'custom',
          ...click('#logout'),
          cleanup: { forget: ['dato'], reset: ['f'], removeStorage: [{ storageType: 'localStorage', key: 'user' }] },
          parameters: [],
        },
        {
          id: 'leer',
          name: 'lectura',
          eventType: 'custom',
          ...click('#other'),
          parameters: [{ key: 'dato', source: 'remembered', value: 'dato', default: 'vacio' }],
        }
      );
      await site.page.click('#login');
      await site.page.click('#pay');
      await site.page.click('#logout');
      expect(
        await site.page.evaluate(() => [
          localStorage.getItem('user'),
          localStorage.getItem('tracker_flow_f'),
          localStorage.getItem('tracker_memory'),
        ])
      ).toEqual([null, null, null]);
      await site.page.click('#other');
      expect(await site.events()).toMatchObject([{ name: 'logout' }, { name: 'lectura', dato: 'vacio' }]);
      await site.close();
    }, 120_000);

    it('un dato recordado vence, y lo de una página no pasa a la siguiente', async () => {
      const read = {
        id: 'leer',
        name: 'lectura',
        eventType: 'custom',
        ...click('#other'),
        parameters: [
          { key: 'a', source: 'remembered', value: 'corto' },
          { key: 'b', source: 'remembered', value: 'pagina' },
        ],
      };
      const site = await open(
        {
          id: 'g',
          name: 'x',
          eventType: 'custom',
          emit: false,
          ...click('#login'),
          remember: [
            { as: 'corto', source: 'fixed', value: 'uno', expiresMs: 1000 },
            { as: 'pagina', source: 'fixed', value: 'dos', scope: 'page' },
          ],
        },
        read
      );
      await site.page.click('#login');
      await site.page.click('#other');
      expect(await site.events()).toMatchObject([{ name: 'lectura', a: 'uno', b: 'dos' }]);
      await site.advance(1001);
      await site.page.goto(`${ORIGIN}/planes/pro`);
      await site.register(read);
      await site.page.evaluate(() => ((window as any).__trackerClockOffset = 1001));
      await site.page.click('#other');
      const [after] = await site.events();
      expect(after).toEqual({ name: 'lectura' });
      await site.close();
    }, 120_000);
  });

  describe('tiempo y frecuencia', () => {
    it('delayMs lee el dato después de que el sitio lo actualiza, y waitFor espera hasta que exista', async () => {
      const site = await open(
        {
          id: 'tarde',
          name: 'con_espera',
          eventType: 'custom',
          ...click('#pay'),
          delayMs: 300,
          parameters: [{ key: 'status', source: 'innerText', targetSelector: '#status' }],
        },
        {
          id: 'aparece',
          name: 'con_waitfor',
          eventType: 'custom',
          ...click('#pay'),
          waitFor: { source: 'innerText', targetSelector: '#late', timeoutMs: 3000 },
          parameters: [{ key: 'option', source: 'innerText', targetSelector: '#late' }],
        },
        {
          id: 'nunca',
          name: 'sin_dato',
          eventType: 'custom',
          ...click('#pay'),
          waitFor: { source: 'innerText', targetSelector: '#jamas', timeoutMs: 400 },
          parameters: [],
        }
      );
      await site.page.evaluate(() => {
        document.getElementById('pay')!.addEventListener('click', () => {
          setTimeout(() => (document.getElementById('status')!.textContent = 'aprobado'), 100);
          setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p id="late">listo</p>'), 700);
        });
      });
      await site.page.click('#pay');
      await site.page.waitForTimeout(1300);
      expect(await site.events()).toMatchObject([
        { name: 'con_espera', status: 'aprobado' },
        { name: 'con_waitfor', option: 'listo' },
      ]);
      expect(
        (await site.page.evaluate(() => (window as any).tracker.getTrace()))
          .filter((item: any) => item.id === 'nunca')
          .map((item: any) => item.reason)
      ).toEqual(['waitFor']);
      await site.close();
    }, 120_000);

    it('frequency limita cuántas veces cuenta por página, y por sesión se mantiene al recargar', async () => {
      const page = {
        id: 'pp',
        name: 'por_pagina',
        eventType: 'custom',
        ...click('#pay'),
        frequency: { max: 2, per: 'page' },
        parameters: [{ key: 'n', source: 'timestamp' }],
      };
      const session = {
        id: 'ps',
        name: 'por_sesion',
        eventType: 'custom',
        ...click('#other'),
        frequency: { max: 1, per: 'session' },
        parameters: [{ key: 'n', source: 'timestamp' }],
      };
      const site = await open(page, session);
      for (let index = 0; index < 3; index++) {
        await site.page.click('#pay');
        await site.page.click('#other');
        await site.page.waitForTimeout(550);
      }
      expect((await site.events()).map((event) => event.name).sort()).toEqual([
        'por_pagina',
        'por_pagina',
        'por_sesion',
      ]);
      await site.page.goto(`${ORIGIN}/planes/pro`);
      await site.register(page, session);
      await site.page.click('#pay');
      await site.page.click('#other');
      expect((await site.events()).map((event) => event.name)).toEqual(['por_pagina']);
      await site.close();
    }, 120_000);
  });

  describe('señales', () => {
    it('detecta que algo desaparece, que cambia un atributo o un texto, el foco, una tecla y el tiempo en la página', async () => {
      const site = await open(
        {
          id: 's1',
          name: 'banner_cerrado',
          eventType: 'custom',
          trigger: 'element-removed',
          selector: '#banner',
          parameters: [],
        },
        {
          id: 's2',
          name: 'menu_abierto',
          eventType: 'custom',
          trigger: 'attribute-change',
          selector: '#pay',
          attributeChangeConfig: { attribute: 'aria-expanded', value: 'true' },
          parameters: [{ key: 'kind', source: 'attribute', value: 'data-kind' }],
        },
        {
          id: 's3',
          name: 'estado_cambio',
          eventType: 'custom',
          trigger: 'text-change',
          selector: '#status',
          parameters: [{ key: 'status', source: 'innerText' }],
        },
        { id: 's4', name: 'campo_foco', eventType: 'custom', trigger: 'focusin', selector: '#amount', parameters: [] },
        {
          id: 's5',
          name: 'enter',
          eventType: 'custom',
          trigger: 'keydown',
          selector: '#amount',
          keyConfig: { key: 'Enter' },
          parameters: [],
        },
        {
          id: 's6',
          name: 'medio_segundo',
          eventType: 'custom',
          trigger: 'timer',
          timerConfig: { ms: 500 },
          parameters: [],
        }
      );
      await site.page.evaluate(() => {
        document.getElementById('banner')!.remove();
        document.getElementById('pay')!.setAttribute('aria-expanded', 'true');
        document.getElementById('pay')!.setAttribute('data-other', 'x');
        document.getElementById('status')!.textContent = 'aprobado';
      });
      await site.page.focus('#amount');
      await site.page.keyboard.press('a');
      await site.page.keyboard.press('Enter');
      await site.page.waitForTimeout(700);
      const found = await site.events();
      expect(found.map((event) => event.name).sort()).toEqual([
        'banner_cerrado',
        'campo_foco',
        'enter',
        'estado_cambio',
        'medio_segundo',
        'menu_abierto',
      ]);
      expect(found.find((event) => event.name === 'menu_abierto')).toMatchObject({ kind: 'primary' });
      expect(found.find((event) => event.name === 'estado_cambio')).toMatchObject({ status: 'aprobado' });
      await site.close();
    }, 120_000);
  });

  describe('fuentes y transformaciones', () => {
    it('lee de la página, de la aplicación y de la capa de datos, sin llamar a funciones del sitio', async () => {
      const site = await open({
        id: 'f',
        name: 'fuentes',
        eventType: 'custom',
        ...click('#pay'),
        parameters: [
          { key: 'title', source: 'pageTitle' },
          { key: 'tier', source: 'meta', value: 'plan-tier' },
          { key: 'segment', source: 'windowVariable', value: 'app.user.tier' },
          { key: 'blocked', source: 'windowVariable', value: 'app.secret' },
          { key: 'cart_total', source: 'dataLayer', value: 'cart.total', dataLayerEvent: 'cart' },
          { key: 'cost', source: 'labelValue', value: 'costo total' },
          { key: 'items', source: 'count', value: '.item' },
          { key: 'expanded', source: 'attribute', value: 'aria-expanded' },
          { key: 'method', source: 'selectedText', targetSelector: '#method' },
          { key: 'accepted', source: 'checked', targetSelector: '#terms' },
          {
            key: 'total',
            source: 'computed',
            operation: 'add',
            operands: [
              { source: 'value', targetSelector: '#amount' },
              { source: 'dataLayer', value: 'cart.total' },
              0.5,
            ],
          },
          {
            key: 'label',
            source: 'computed',
            operation: 'concat',
            separator: '-',
            operands: [
              { source: 'pathSegment', value: 0 },
              { source: 'urlParam', value: 'plan' },
            ],
          },
        ],
      });
      await site.page.click('#pay');
      const [found] = await site.events();
      expect(found).toMatchObject({
        title: 'planes',
        tier: 'gold',
        segment: 'vip',
        cart_total: 120,
        cost: 1250.5,
        items: 3,
        expanded: 'false',
        method: 'yape',
        accepted: 'true',
        total: 170.5,
        label: 'planes-anual',
      });
      expect(found).not.toHaveProperty('blocked');
      await site.close();
    }, 120_000);

    it('transforma el dato en orden y usa el valor por defecto cuando no hay nada', async () => {
      const site = await open({
        id: 't',
        name: 'transformado',
        eventType: 'custom',
        ...click('#pay'),
        parameters: [
          {
            key: 'plan',
            source: 'pagePath',
            transform: [{ extract: '/planes/(\\w+)' }, { map: { pro: 'Profesional', basic: 'Inicial' } }],
          },
          {
            key: 'unknown',
            source: 'urlParam',
            value: 'plan',
            transform: [{ map: { mensual: 'm' }, otherwise: 'otro' }],
          },
          { key: 'amount', source: 'labelValue', value: 'Costo total', transform: [{ number: true }, { round: 0 }] },
          {
            key: 'first',
            source: 'fixed',
            value: 'uno,dos,tres',
            transform: [{ split: { by: ',', pick: -1 } }, { upper: true }],
          },
          {
            key: 'clean',
            source: 'fixed',
            value: 'SKU-00123',
            transform: [{ replace: { pattern: '^SKU-0*', with: '' } }],
          },
          {
            key: 'email_hash',
            source: 'fixed',
            value: ' Ana@Ejemplo.com ',
            transform: [{ trim: true }, { hash: true }],
          },
          { key: 'coupon_state', source: 'urlParam', value: 'cupon', default: 'sin cupon' },
        ],
      });
      await site.page.click('#pay');
      const [found] = await site.events();
      expect(found).toMatchObject({
        plan: 'profesional',
        unknown: 'otro',
        amount: 1251,
        first: 'tres',
        clean: 123,
        coupon_state: 'sin cupon',
      });
      expect(String(found.email_hash)).toMatch(/^[0-9a-f]{64}$/);
      await site.close();
    }, 120_000);
  });

  describe('explicar qué pasó', () => {
    it('getTrace dice por qué un evento no salió', async () => {
      const site = await open(
        {
          id: 'no',
          name: 'bloqueado',
          eventType: 'custom',
          ...click('#pay'),
          when: [{ value: { source: 'urlParam', value: 'plan' }, equals: 'mensual' }],
          parameters: [],
        },
        { id: 'si', name: 'enviado', eventType: 'custom', ...click('#pay'), parameters: [] }
      );
      await site.page.click('#pay');
      await site.events();
      const trace = await site.page.evaluate(() =>
        (window as any).tracker.getTrace().map((item: any) => `${item.id}:${item.reason}`)
      );
      expect(trace).toEqual(expect.arrayContaining(['no:when', 'si:emitted']));
      await site.close();
    }, 120_000);
  });
});
