/* eslint-disable @typescript-eslint/no-explicit-any */
// Corre el SDK real (JS plano) y lee globals del navegador sin tipos propios.
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Page } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

/** Las jugadas que enseña `signals.md` funcionan con el SDK real: medir un resultado y no un intento. */
const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const ORIGIN = 'http://127.0.0.1:51997';
const HTML = `<!doctype html><html><head><script>localStorage.setItem('user', JSON.stringify({ balance: 10 }));</script></head><body>
<button data-action="pay" onclick="sessionStorage.setItem('last_amount', '50')">Pagar</button>
<button id="credit" onclick="localStorage.setItem('user', JSON.stringify({ balance: 60 }))">Acreditar</button>
<button id="fail" onclick="var t=document.createElement('div');t.setAttribute('role','alert');t.textContent='Tarjeta rechazada';document.body.appendChild(t)">Fallar</button>
</body></html>`;

describe('SDK - señales de resultado', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  async function open(config: object): Promise<{ page: Page; events: () => Promise<any[]> }> {
    const page = await (await browser.newContext()).newPage();
    await page.route(`${ORIGIN}/recarga`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML })
    );
    await page.addInitScript({ path: SDK_PATH });
    await page.goto(`${ORIGIN}/recarga`);
    await page.evaluate((eventConfig) => (window as any).tracker.registerEvent(eventConfig), config);
    return {
      page,
      events: () => page.evaluate(() => (window as any).dataLayer.filter((entry: any) => /\.track$/.test(entry.event))),
    };
  }

  it('un dato que el sitio guarda: el evento sale cuando cambia, con el valor nuevo', async () => {
    const { page, events } = await open({
      id: 'saldo_actualizado',
      name: 'balance_update',
      eventType: 'custom',
      trigger: 'storage-change',
      storageChangeConfig: { storageType: 'localStorage', key: 'user' },
      parameters: [{ key: 'value', source: 'localStorage', value: 'user', capturedValue: 'balance' }],
    });
    await page.click('[data-action="pay"]');
    await page.waitForTimeout(800);
    expect(await events()).toHaveLength(0);
    await page.click('#credit');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const [found] = await events();
    expect(found).toMatchObject({ event_name: 'balance_update' });
    expect(JSON.stringify(found)).toContain('60');
    await page.context().close();
  }, 120_000);

  it('intento y resultado en dos pasos: sin el intento no cuenta, y con los dos sale una vez', async () => {
    const config = {
      id: 'recarga_ok',
      name: 'recarga_ok',
      eventType: 'custom',
      multiTriggerMode: 'sequence',
      sequenceConfig: { timeout: 600000 },
      triggers: [
        { id: 'intento', trigger: 'click', selector: '[data-action="pay"]' },
        {
          id: 'resultado',
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'localStorage', key: 'user' },
        },
      ],
      parameters: [{ key: 'value', source: 'sessionStorage', value: 'last_amount' }],
    };
    const alone = await open(config);
    await alone.page.click('#credit');
    await alone.page.waitForTimeout(1500);
    expect(await alone.events()).toHaveLength(0);
    await alone.page.context().close();

    const { page, events } = await open(config);
    await page.click('[data-action="pay"]');
    await page.click('#credit');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const found = await events();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ event_name: 'recarga_ok' });
    expect(JSON.stringify(found[0])).toContain('50');
    await page.context().close();
  }, 120_000);

  it('un aviso que aparece: mide el error con su texto y la ruta', async () => {
    const { page, events } = await open({
      id: 'pago_error',
      name: 'form_error',
      eventType: 'custom',
      trigger: 'element-visible',
      selector: '[role="alert"]',
      parameters: [
        { key: 'error_type', source: 'innerText' },
        { key: 'section', source: 'pagePath' },
      ],
    });
    await page.click('#fail');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const [found] = await events();
    expect(found).toMatchObject({ event_name: 'form_error' });
    expect(JSON.stringify(found)).toMatch(/tarjeta rechazada/i);
    expect(JSON.stringify(found)).toContain('/recarga');
    await page.context().close();
  }, 120_000);
});

describe('SDK - condiciones y fuentes para señales', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  const PAGE = `<!doctype html><html><head><script>localStorage.setItem('user', JSON.stringify({ balance: 10, name: 'a' }));</script></head><body>
<div class="card"><span class="name">Plan Pro</span><button id="buy">Comprar</button></div></body></html>`;
  async function open(
    config: object,
    path = '/planes/pro?plan=pro%20anual&x=1'
  ): Promise<{ page: Page; events: () => Promise<any[]> }> {
    const page = await (await browser.newContext()).newPage();
    await page.route(
      (url) => url.origin === ORIGIN,
      (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })
    );
    await page.addInitScript({ path: SDK_PATH });
    await page.goto(`${ORIGIN}${path}`);
    await page.evaluate((eventConfig) => (window as any).tracker.registerEvent(eventConfig), config);
    return {
      page,
      events: () => page.evaluate(() => (window as any).dataLayer.filter((entry: any) => /\.track$/.test(entry.event))),
    };
  }
  const set = (page: Page, user: object) =>
    page.evaluate((value) => localStorage.setItem('user', JSON.stringify(value)), user);
  const dataOf = (entry: any): Record<string, unknown> => entry.event_data ?? entry;

  it('con path y direction, solo cuenta cuando ese dato sube, y trae cuánto subió y cuánto había', async () => {
    const { page, events } = await open({
      id: 'saldo_subio',
      name: 'balance_update',
      eventType: 'custom',
      trigger: 'storage-change',
      storageChangeConfig: { storageType: 'localStorage', key: 'user', path: 'balance', direction: 'increase' },
      parameters: [
        { key: 'value', source: 'storageChangeDelta' },
        { key: 'previous', source: 'storagePreviousValue' },
      ],
    });
    await set(page, { balance: 10, name: 'otro' });
    await set(page, { balance: 4, name: 'otro' });
    await page.waitForTimeout(700);
    expect(await events()).toHaveLength(0);
    await set(page, { balance: 54.5, name: 'otro' });
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const found = await events();
    expect(found).toHaveLength(1);
    expect(dataOf(found[0])).toMatchObject({ value: 50.5, previous: 4 });
    await page.context().close();
  }, 120_000);

  it('direction decrease mide solo las bajadas', async () => {
    const { page, events } = await open({
      id: 'saldo_bajo',
      name: 'balance_spent',
      eventType: 'custom',
      trigger: 'storage-change',
      storageChangeConfig: { storageType: 'localStorage', key: 'user', path: 'balance', direction: 'decrease' },
      parameters: [{ key: 'value', source: 'storageChangeDelta' }],
    });
    await set(page, { balance: 30 });
    await page.waitForTimeout(700);
    expect(await events()).toHaveLength(0);
    await set(page, { balance: 25 });
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    expect(dataOf((await events())[0])).toMatchObject({ value: 5 });
    await page.context().close();
  }, 120_000);

  it('lee un parámetro de la dirección, una parte de la ruta y un identificador nuevo en cada evento', async () => {
    const { page, events } = await open({
      id: 'compra',
      name: 'plan_select',
      eventType: 'custom',
      trigger: 'click',
      selector: '#buy',
      parameters: [
        { key: 'plan', source: 'urlParam', value: 'plan' },
        { key: 'missing', source: 'urlParam', value: 'no_esta' },
        { key: 'section', source: 'pathSegment', value: 0 },
        { key: 'item_name', source: 'pathSegment', value: -1 },
        { key: 'transaction_id', source: 'generatedId', value: 'rec_' },
      ],
    });
    await page.click('#buy');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const first = dataOf((await events())[0]);
    expect(first).toMatchObject({ plan: 'pro anual', section: 'planes', item_name: 'pro' });
    expect(first).not.toHaveProperty('missing');
    expect(String(first.transaction_id)).toMatch(/^rec_[a-z0-9]{8,}$/);
    await page.waitForTimeout(2200);
    await page.click('#buy');
    await page.waitForFunction(
      () => (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').length === 2,
      null,
      { timeout: 5000 }
    );
    expect(dataOf((await events())[1]).transaction_id).not.toBe(first.transaction_id);
    await page.context().close();
  }, 120_000);

  it('lee el dato de otro elemento de la página o de uno dentro de la tarjeta', async () => {
    const { page, events } = await open({
      id: 'compra_card',
      name: 'plan_select',
      eventType: 'custom',
      trigger: 'click',
      selector: '#buy',
      parameters: [
        { key: 'item_name', source: 'innerText', elementSelector: '.card', childSelector: '.name' },
        { key: 'option', source: 'innerText', targetSelector: '.card .name' },
        { key: 'missing', source: 'innerText', targetSelector: '.no-existe' },
      ],
    });
    await page.click('#buy');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const data = dataOf((await events())[0]);
    expect(data).toMatchObject({ item_name: 'plan pro', option: 'plan pro' });
    expect(data).not.toHaveProperty('missing');
    await page.context().close();
  }, 120_000);

  it('fallbacks prueba las alternativas en orden cuando la fuente no trae nada', async () => {
    const { page, events } = await open({
      id: 'compra_alt',
      name: 'plan_select',
      eventType: 'custom',
      trigger: 'click',
      selector: '#buy',
      parameters: [
        {
          key: 'item_name',
          source: 'sessionStorage',
          value: 'no_guardado',
          fallbacks: [
            { source: 'urlParam', value: 'tampoco' },
            { source: 'innerText', elementSelector: '.card' },
          ],
        },
        { key: 'plan', source: 'urlParam', value: 'plan', fallbacks: [{ source: 'fixed', value: 'no se usa' }] },
      ],
    });
    await page.click('#buy');
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5000 }
    );
    const data = dataOf((await events())[0]);
    expect(String(data.item_name)).toContain('plan pro');
    expect(data.plan).toBe('pro anual');
    await page.context().close();
  }, 120_000);
});

describe('SDK - mensajes de otra ventana', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await defaultLauncher();
  }, 120_000);
  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  async function open(
    config: object
  ): Promise<{ page: Page; events: () => Promise<any[]>; send: (data: unknown) => Promise<void> }> {
    const page = await (await browser.newContext()).newPage();
    await page.route(
      (url) => url.origin === ORIGIN,
      (route) =>
        route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><body></body></html>' })
    );
    await page.addInitScript({ path: SDK_PATH });
    await page.goto(`${ORIGIN}/juego`);
    await page.evaluate((eventConfig) => (window as any).tracker.registerEvent(eventConfig), config);
    return {
      page,
      events: () =>
        page.evaluate(() =>
          (window as any).dataLayer
            .filter((entry: any) => entry.event === 'custom.track')
            .map((entry: any) => ({ name: entry.event_name, ...(entry.event_data ?? entry) }))
        ),
      send: async (data) => {
        await page.evaluate((message) => window.postMessage(message, '*'), data);
        await page.waitForTimeout(400);
      },
    };
  }
  const BET = {
    id: 'apuesta',
    name: 'bet_placed',
    eventType: 'custom',
    trigger: 'postmessage',
    postMessageConfig: { messageType: 'BET_PLACED', typeKey: 'payload.eventType' },
    parameters: [
      { key: 'value', source: 'postMessageData', value: 'payload.stake' },
      { key: 'option', source: 'postMessageData', value: 'payload.selections[0].name' },
    ],
  };

  it('lee el tipo en el camino indicado, también si el mensaje llega como texto JSON', async () => {
    const { page, events, send } = await open(BET);
    await send({ payload: { eventType: 'ODDS_CHANGED', stake: 1 } });
    await send({ type: 'BET_PLACED' });
    expect(await events()).toEqual([]);
    await send(
      JSON.stringify({ payload: { eventType: 'BET_PLACED', stake: 25.5, selections: [{ name: 'Local gana' }] } })
    );
    expect(await events()).toMatchObject([{ name: 'bet_placed', value: 25.5, option: 'local gana' }]);
    await page.context().close();
  }, 120_000);

  it('con origins, ignora los mensajes de otros sitios', async () => {
    const other = await open({
      ...BET,
      id: 'apuesta_ajena',
      postMessageConfig: { ...BET.postMessageConfig, origins: ['https://proveedor.example'] },
    });
    await other.send({ payload: { eventType: 'BET_PLACED', stake: 5 } });
    expect(await other.events()).toEqual([]);
    await other.page.context().close();

    const own = await open({
      ...BET,
      id: 'apuesta_propia',
      postMessageConfig: { ...BET.postMessageConfig, origins: [ORIGIN] },
    });
    await own.send({ payload: { eventType: 'BET_PLACED', stake: 5 } });
    expect(await own.events()).toMatchObject([{ name: 'bet_placed', value: 5 }]);
    await own.page.context().close();
  }, 120_000);

  it('sin typeKey sigue comparando con type, como antes', async () => {
    const { page, events, send } = await open({
      ...BET,
      id: 'simple',
      postMessageConfig: { messageType: 'DONE' },
      parameters: [{ key: 'value', source: 'postMessageData', value: 'amount' }],
    });
    await send({ type: 'DONE', amount: 9 });
    expect(await events()).toMatchObject([{ name: 'bet_placed', value: 9 }]);
    await page.context().close();
  }, 120_000);
});
