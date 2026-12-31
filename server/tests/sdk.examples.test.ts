/** Cada ejemplo de sdk/EXAMPLES.md se ejecuta tal como está escrito, con el SDK real. */
import { readFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type Site, type SiteOptions } from './helpers/sdk-site.js';

const guide = readFileSync(new URL('../../sdk/EXAMPLES.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const examples = new Map(
  guide
    .split('\n## ')
    .slice(1)
    .map((part) => [part.slice(0, part.indexOf('\n')), /```js\n([\s\S]*?)```/.exec(part)![1]!])
);

interface Case extends Omit<SiteOptions, 'events' | 'pages'> {
  html: string;
  act?: (site: Site) => Promise<unknown>;
  expected: object[];
}

const alertPage = `<button id="b" onclick="document.querySelector('#out').innerHTML='';setTimeout(()=>document.querySelector('#out').innerHTML='<p role=alert>Error</p>',50)">Entrar</button><div id="out"></div>`;

const cases: Record<string, Case> = {
  'Clic en un botón': {
    html: '<button data-cta="cotizar">Cotiza aquí</button>',
    act: (s) => s.page.click('button'),
    expected: [{ name: 'cta_click', link_text: 'cotiza aqui', section: 'hero' }],
  },
  'Formulario enviado con éxito': {
    html: `<button onclick="document.body.insertAdjacentHTML('beforeend','<p class=form-success>Gracias</p>')">Enviar</button>`,
    act: (s) => s.page.click('button'),
    expected: [{ name: 'generate_lead', form_id: 'contacto' }],
  },
  Compra: {
    html: '<div id="order" data-order-id="A-991">Total <span class="total">USD 1,250.50</span></div>',
    // La recarga no repite el pedido; el siguiente, en la misma pestaña, sí sale.
    act: async (s) => {
      await s.events();
      await s.page.reload();
      await s.page.evaluate(() => {
        const order = document.querySelector('#order')!;
        const next = order.cloneNode(true) as HTMLElement;
        next.setAttribute('data-order-id', 'A-992');
        order.replaceWith(next);
      });
    },
    expected: [{ name: 'purchase', ecommerce: { transaction_id: 'A-992' } }],
  },
  'Respuesta del servidor': {
    html: `<button onclick="fetch('/api/register',{method:'POST'})">Crear cuenta</button>`,
    api: { '/api/register': { status: 201, body: '{"user":{"plan":"Pro"}}' } },
    act: (s) => s.page.click('button'),
    expected: [{ name: 'sign_up', plan: 'pro' }],
  },
  'Mensaje de un iframe': {
    html: '',
    act: (s) =>
      s.page.evaluate(() => {
        for (const origin of ['https://otro.ejemplo.com', 'https://chat.ejemplo.com']) {
          window.dispatchEvent(
            new MessageEvent('message', {
              origin,
              data: { payload: { eventType: 'CHAT_STARTED', topic: origin.includes('otro') ? 'ajeno' : 'ventas' } },
            })
          );
        }
      }),
    expected: [{ name: 'chat_start', topic: 'ventas' }],
  },
  'Pantallas de una aplicación': {
    html: '',
    act: (s) => s.push('/planes'),
    expected: [
      { name: 'screen_view', screen_path: '/' },
      { name: 'screen_view', screen_path: '/planes' },
    ],
  },
  'Solo si se cumple una condición': {
    html: `<span class="cart-total">$ 80</span><button data-action="checkout">Pagar</button>`,
    act: async (s) => {
      await s.page.click('button');
      await s.page.evaluate(() => void (document.querySelector('.cart-total')!.textContent = '$ 120'));
      await s.page.waitForTimeout(800);
      await s.page.click('button');
    },
    expected: [{ name: 'high_value_checkout', value: 120 }],
  },
  'Flujo con pasos y plazo': {
    html: '<div class="card"><b class="name">Zapato</b><button data-action="add-to-cart">Agregar</button></div>',
    act: async (s) => {
      await s.page.click('button');
      await s.push('/gracias');
      await s.events(800);
      await s.push('/');
      await s.page.click('button');
      await s.page.waitForTimeout(200);
      await s.advance(1_900_000);
    },
    expected: [
      { name: 'purchase_flow_done', item_name: 'zapato' },
      { name: 'cart_abandoned', item_name: 'zapato' },
    ],
  },
  'La tercera vez que algo falla': {
    html: alertPage,
    act: async (s) => {
      for (let i = 0; i < 4; i++) {
        await s.page.click('#b');
        await s.page.waitForTimeout(900);
      }
    },
    expected: [{ name: 'login_blocked' }],
  },
  'Cierre de sesión que limpia todo': {
    html: '<button data-action="logout">Salir</button>',
    act: (s) => s.page.click('button'),
    expected: [{ name: 'logout' }],
  },
};

describe.concurrent('SDK: ejemplos de la guía', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => void (browser = await defaultLauncher()), 120_000);
  afterAll(async () => closeBrowser(browser), 120_000);

  it('todos los ejemplos tienen su prueba', ({ expect }) => {
    expect([...examples.keys()]).toEqual(Object.keys(cases));
  });

  it.for(Object.entries(cases))('%s', async ([title, { html, act, expected, ...options }], { expect }) => {
    const site = await openSite(browser, {
      ...options,
      pages: { '*': `${html}<script>${examples.get(title)}</script>` },
    });
    if (title === 'Compra') {
      expect(await site.events()).toMatchObject([
        { name: 'purchase', ecommerce: { transaction_id: 'A-991', value: 1250.5, currency: 'USD' } },
      ]);
    }
    await act?.(site);
    const sent = await site.events(700);
    expect(sent).toHaveLength(expected.length);
    expect(sent).toMatchObject(expected);
    await site.close();
  });
});
