/* eslint-disable @typescript-eslint/no-explicit-any */
/** El SDK en distintos tipos de sitio, con la configuración escrita como indica la guía de la skill. */
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const ORIGIN = 'http://sitio.test';

let browser: Browser;
beforeAll(async () => {
  browser = await defaultLauncher();
}, 120_000);
afterAll(async () => {
  if (browser) await closeBrowser(browser);
}, 120_000);

/** Abre la página, registra el evento, hace la acción y devuelve lo que llegó al dataLayer. */
async function track(
  body: string,
  config: Record<string, unknown>,
  act: (page: Page) => Promise<unknown> = async () => {}
): Promise<any[]> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.route(`${ORIGIN}/**`, (route) => {
      if (route.request().url().includes('/api/'))
        return route.fulfill({ json: { order: { id: 'A-77', total: 30 }, items: [{ name: 'Lámpara' }] } });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`,
      });
    });
    await page.goto(`${ORIGIN}/inicio`);
    await page.addScriptTag({ path: SDK_PATH });
    await page.evaluate((event) => (window as any).tracker.registerEvent(event), {
      id: 'evento',
      name: 'evento',
      eventType: 'custom',
      ...config,
    });
    await act(page);
    await page.waitForTimeout(150);
    return await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => /\.track$/.test(entry.event ?? ''))
    );
  } finally {
    await context.close();
  }
}

const card = (id: string, name: string, price: string) =>
  `<article class="product-card" data-id="${id}"><img alt="" src="data:,"><h3>${name}</h3><span class="price">${price}</span><button class="add">Agregar</button></article>`;
const CARDS = `<section id="lista">${card('sku-1', 'Mesa', 'S/ 100')}${card('sku-2', 'Silla', 'S/ 50')}${card('sku-3', 'Lámpara', 'S/ 30')}</section>`;
const ID_FROM_CARD = {
  key: 'item_id',
  source: 'data-attribute',
  value: 'id',
  elementSelector: '.product-card',
  paramType: 'item',
};

describe('formularios', () => {
  const form =
    '<form id="f"><input name="correo" type="email" required><button>Enviar</button></form><script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); e.stopPropagation(); e.target.remove(); });</script>';

  it.each(['form-submit', 'submit'])(
    'trigger «%s»: mide el envío de un formulario que no recarga la página',
    async (trigger) => {
      const sent = await track(
        form,
        { trigger, selector: '#f', parameters: [{ key: 'section', source: 'fixed', value: 'contacto' }] },
        async (page) => {
          await page.fill('input', 'a@example.com');
          await page.click('button');
        }
      );
      expect(sent).toMatchObject([{ event_name: 'evento', event_data: { section: 'contacto' } }]);
    }
  );

  it('no cuenta un envío que el navegador rechaza por datos inválidos', async () => {
    expect(await track(form, { trigger: 'form-submit', selector: '#f' }, (page) => page.click('button'))).toEqual([]);
  });

  it.each([
    [
      'lista desplegable',
      '<select id="c"><option value="a">A</option><option value="plan-b">B</option></select>',
      (page: Page) => page.selectOption('#c', 'plan-b'),
    ],
    [
      'opción única',
      '<label>B<input id="c" type="radio" name="p" value="plan-b"></label>',
      (page: Page) => page.click('label'),
    ],
  ])('mide el cambio de una %s con su valor', async (_name, html, act) => {
    expect(
      await track(html, { trigger: 'change', selector: '#c', parameters: [{ key: 'option', source: 'value' }] }, act)
    ).toMatchObject([{ event_data: { option: 'plan-b' } }]);
  });
});

describe('tiendas', () => {
  it('agregar al carrito envía solo el producto del botón, no los elementos que lo rodean', async () => {
    const [event] = await track(
      CARDS,
      {
        eventType: 'ecommerce',
        name: 'add_to_cart',
        trigger: 'click',
        selector: '.add',
        parameters: [ID_FROM_CARD, { key: 'currency', source: 'fixed', value: 'PEN', paramType: 'ecommerce' }],
      },
      (page) => page.click('[data-id="sku-2"] .add')
    );
    expect(event.ecommerce).toEqual({ currency: 'PEN', items: [{ item_id: 'sku-2' }] });
  });

  it('elegir una tarjeta envía esa tarjeta, no toda la lista', async () => {
    const [event] = await track(
      CARDS,
      {
        eventType: 'ecommerce',
        name: 'select_item',
        trigger: 'click',
        selector: '.product-card',
        parameters: [ID_FROM_CARD],
      },
      (page) => page.click('[data-id="sku-3"] h3')
    );
    expect(event.ecommerce.items).toEqual([{ item_id: 'sku-3' }]);
  });

  it('ver la lista envía todos los productos con su posición', async () => {
    const [event] = await track(CARDS, {
      eventType: 'ecommerce',
      name: 'view_item_list',
      trigger: 'page-view',
      parameters: [{ key: 'item_id', source: 'data-attribute', value: 'id', paramType: 'item' }],
    });
    expect(event.ecommerce.items).toEqual([
      { item_id: 'sku-1' },
      { item_id: 'sku-2', index: 1 },
      { item_id: 'sku-3', index: 2 },
    ]);
  });

  it('pagar envía cada producto del carrito que está junto al botón', async () => {
    const cart =
      '<div><div class="cart-item" data-id="a">A</div><div class="cart-item" data-id="b">B</div><button id="pagar">Pagar</button></div>';
    const [event] = await track(
      cart,
      {
        eventType: 'ecommerce',
        name: 'begin_checkout',
        trigger: 'click',
        selector: '#pagar',
        parameters: [{ key: 'item_id', source: 'data-attribute', value: 'id', paramType: 'item' }],
      },
      (page) => page.click('#pagar')
    );
    expect(event.ecommerce.items).toEqual([{ item_id: 'a' }, { item_id: 'b', index: 1 }]);
  });

  it('una ficha con datos fijos envía un solo producto', async () => {
    const [event] = await track('<h1>Mesa</h1><p>Detalle</p>', {
      eventType: 'ecommerce',
      name: 'view_item',
      trigger: 'page-view',
      parameters: [{ key: 'item_name', source: 'fixed', value: 'Mesa', paramType: 'item' }],
    });
    expect(event.ecommerce.items).toHaveLength(1);
  });
});

describe('aplicaciones de una página', () => {
  const orderId = { key: 'transaction_id', source: 'httpResponseData', value: 'order.id' };
  const REQUESTS = {
    fetch: () => fetch('/api/pedido', { method: 'POST', body: '{"plan":"pro"}' }).then((r) => r.json()),
    xhr: () => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/pedido');
      xhr.send('{"plan":"pro"}');
    },
  };

  it.each(['fetch', 'xhr'] as const)('lee la respuesta y el pedido de red (%s)', async (kind) => {
    const parameters = [orderId, { key: 'plan', source: 'httpRequestPayload', value: 'plan' }];
    const sent = await track(
      '',
      { trigger: 'http-request', xhrConfig: { endpoint: '/api/pedido', method: 'POST' }, parameters },
      (page) => page.evaluate(REQUESTS[kind] as () => void)
    );
    expect(sent).toMatchObject([{ event_data: { transaction_id: 'A-77', plan: 'pro' } }]);
  });

  it('lee la respuesta con varios triggers', async () => {
    const sent = await track(
      '',
      {
        trigger: 'http-request',
        multiTriggerMode: 'or',
        triggers: [{ id: 'a', trigger: 'http-request', xhrConfig: { endpoint: '/api/pedido' } }],
        parameters: [orderId],
      },
      (page) => page.evaluate(REQUESTS.fetch)
    );
    expect(sent).toMatchObject([{ event_data: { transaction_id: 'A-77' } }]);
  });

  it('un clic lee la respuesta de un pedido anterior elegido con httpUrlFilter', async () => {
    const sent = await track(
      '<button id="b">Ver</button>',
      { trigger: 'click', selector: '#b', parameters: [{ ...orderId, httpUrlFilter: '/api/pedido' }] },
      async (page) => {
        await page.evaluate(REQUESTS.fetch);
        await page.waitForTimeout(50);
        await page.click('#b');
      }
    );
    expect(sent).toMatchObject([{ event_data: { transaction_id: 'A-77' } }]);
  });

  it('mide cada pantalla al navegar sin recargar', async () => {
    const sent = await track(
      '',
      {
        trigger: 'page-view',
        filters: { pageFilter: { enabled: false, spa: true } },
        spa: true,
        parameters: [{ key: 'path', source: 'pagePath' }],
      },
      (page) => page.evaluate(() => history.pushState({}, '', '/planes'))
    );
    expect(sent.map((entry) => entry.event_data.path)).toEqual(['/inicio', '/planes']);
  });
});

describe('páginas difíciles', () => {
  it('mide un botón con icono dentro de una ventana que aparece después y frena los clics', async () => {
    const html = `<button id="abrir">Abrir</button><script>document.getElementById('abrir').onclick = () => { document.body.insertAdjacentHTML('beforeend', '<div id="modal"><button class="ok"><svg width="20" height="20"><rect width="20" height="20"/></svg>Aceptar oferta</button></div>'); const modal = document.getElementById('modal'); modal.addEventListener('click', (e) => { e.stopImmediatePropagation(); modal.remove(); }, true); };</script>`;
    const sent = await track(
      html,
      { trigger: 'click', selector: '#modal .ok', parameters: [{ key: 'option', source: 'innerText' }] },
      async (page) => {
        await page.click('#abrir');
        await page.click('#modal svg');
      }
    );
    expect(sent).toMatchObject([{ event_data: { option: 'aceptar oferta' } }]);
  });

  it('conserva los parámetros de un enlace', async () => {
    const sent = await track(
      '<a href="/ficha?id=7&color=azul#fotos" onclick="return false">Ver</a>',
      { trigger: 'click', selector: 'a', parameters: [{ key: 'link', source: 'href' }] },
      (page) => page.click('a')
    );
    expect(sent[0].event_data.link).toBe(`${ORIGIN}/ficha?id=7&color=azul#fotos`);
  });

  it('recibe el mensaje de un formulario incrustado en un iframe', async () => {
    const html = `<iframe srcdoc="<script>parent.postMessage({ type: 'nada' }, '*')</script><button onclick=&quot;parent.postMessage({ type: 'form_ok', plan: 'pro' }, '*')&quot;>Enviar</button>"></iframe>`;
    const sent = await track(
      html,
      {
        trigger: 'postmessage',
        postMessageConfig: { messageType: 'form_ok' },
        parameters: [{ key: 'plan', source: 'postMessageData', value: 'plan' }],
      },
      (page) => page.frameLocator('iframe').locator('button').click()
    );
    expect(sent).toMatchObject([{ event_data: { plan: 'pro' } }]);
  });

  it.each([
    ['codificada', encodeURIComponent('{"plan":"pro"}')],
    ['con «=» dentro del valor', '{"plan":"pro","t":"a=b"}'],
  ])('lee una cookie JSON %s', async (_name, value) => {
    const sent = await track(
      '<button id="b">Ver</button>',
      {
        trigger: 'click',
        selector: '#b',
        parameters: [{ key: 'plan', source: 'cookie', value: 'datos', capturedValue: 'plan' }],
      },
      async (page) => {
        await page.evaluate((cookie) => {
          document.cookie = `datos=${cookie}`;
        }, value);
        await page.click('#b');
      }
    );
    expect(sent).toMatchObject([{ event_data: { plan: 'pro' } }]);
  });

  it('mide un elemento dentro de un componente web por su contenedor', async () => {
    const html = `<mi-boton></mi-boton><script>customElements.define('mi-boton', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<button>Comprar</button>'; } });</script>`;
    expect(
      await track(html, { trigger: 'click', selector: 'mi-boton' }, (page) => page.click('mi-boton button'))
    ).toHaveLength(1);
  });
});
