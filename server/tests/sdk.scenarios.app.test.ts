/** Aplicaciones que navegan sin recargar, formularios, sesión y comportamiento. */
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';
import { openSite, type SiteOptions } from './helpers/sdk-site.js';

const click = (selector: string) => ({ trigger: 'click', selector });
const custom = { eventType: 'custom', parameters: [] };
const view = (paths: string[], matchType = 'exact') => ({
  trigger: 'page-view',
  filters: { pageFilter: { enabled: true, paths, matchType, spa: true } },
});

describe.concurrent('SDK: escenarios de aplicaciones', { timeout: 120_000 }, () => {
  let browser: Browser;
  beforeAll(async () => void (browser = await defaultLauncher()), 120_000);
  afterAll(async () => closeBrowser(browser), 120_000);
  const open = (options: SiteOptions) => openSite(browser, options);

  it('cuenta cada pantalla una vez, con su título, y no la misma dirección escrita de nuevo', async ({ expect }) => {
    const s = await open({
      pages: { '*': '' },
      events: [
        {
          id: 'v',
          name: 'pantalla',
          eventType: 'custom',
          ...view(['/'], 'contains'),
          parameters: [
            { key: 'ruta', source: 'pagePath' },
            { key: 'titulo', source: 'pageTitle' },
            { key: 'n', source: 'generatedId' },
          ],
        },
      ],
    });
    await s.page.evaluate(() => {
      history.replaceState({ a: 1 }, '', location.href);
      history.pushState({}, '', '/planes');
      document.title = 'Planes';
      history.replaceState({ b: 2 }, '', '/planes');
    });
    await s.page.evaluate(() => {
      history.pushState({}, '', '/pago');
      document.title = 'Pago';
    });
    expect(await s.events()).toMatchObject([
      { ruta: '/', titulo: 'sitio' },
      { ruta: '/planes', titulo: 'planes' },
      { ruta: '/pago', titulo: 'pago' },
    ]);
    await s.page.goBack();
    expect((await s.events()).map((event) => event.ruta)).toEqual(['/', '/planes', '/pago', '/planes']);
    await s.close();
  });

  it('una redirección en la misma tarea cuenta las dos direcciones, cada una con la suya', async ({ expect }) => {
    const s = await open({
      pages: { '*': '' },
      events: [
        {
          id: 'v',
          name: 'pantalla',
          eventType: 'custom',
          ...view(['/x'], 'contains'),
          parameters: [{ key: 'ruta', source: 'pagePath' }],
        },
      ],
    });
    await s.page.evaluate(() => {
      history.pushState({}, '', '/x/1');
      history.replaceState({}, '', '/x/2');
    });
    expect((await s.events()).map((event) => event.ruta)).toEqual(['/x/1', '/x/2']);
    await s.close();
  });

  it('filtros de página: exacto, contiene y patrón; un patrón roto no frena a los demás', async ({ expect }) => {
    const s = await open({
      pages: { '*': '' },
      events: [
        { id: 'roto', name: 'roto', ...custom, ...view(['('], 'regex') },
        { id: 'e', name: 'exacto', ...custom, ...view(['/planes']) },
        { id: 'c', name: 'contiene', ...custom, ...view(['planes'], 'contains') },
        { id: 'r', name: 'patron', ...custom, ...view(['^/planes/\\d+$'], 'regex') },
      ],
    });
    await s.push('/planes');
    expect(await s.names()).toEqual(['exacto', 'contiene']);
    await s.page.waitForTimeout(2000);
    await s.push('/planes/12');
    expect(await s.names()).toEqual(['exacto', 'contiene', 'contiene', 'patron']);
    await s.close();
  });

  it('formulario: el intento, el error y el éxito son señales distintas', async ({ expect }) => {
    const page = `<form id="f" novalidate><input id="mail"><button>Enviar</button></form><div id="out"></div>
      <script>f.onsubmit=e=>{e.preventDefault();const ok=mail.value.includes('@');mail.setAttribute('aria-invalid',ok?'false':'true');out.innerHTML=ok?'<p class="ok">Gracias</p>':'<p class="bad">Correo inválido</p>'}</script>`;
    const s = await open({
      pages: { '*': page },
      events: [
        { id: 'i', name: 'intento', ...custom, trigger: 'form-submit', selector: '#f' },
        { id: 'k', name: 'enviado', ...custom, trigger: 'element-visible', selector: '.ok' },
        {
          id: 'b',
          name: 'error',
          eventType: 'custom',
          trigger: 'element-visible',
          selector: '.bad',
          parameters: [{ key: 'msg', source: 'innerText' }],
        },
        {
          id: 'v',
          name: 'campo_invalido',
          ...custom,
          trigger: 'attribute-change',
          selector: '#mail',
          attributeChangeConfig: { attribute: 'aria-invalid', value: 'true' },
        },
      ],
    });
    await s.page.click('#f button');
    expect((await s.names()).sort()).toEqual(['campo_invalido', 'error', 'intento']);
    await s.page.waitForTimeout(2000);
    await s.page.fill('#mail', 'a@b.co');
    await s.page.click('#f button');
    expect((await s.names()).slice(3).sort()).toEqual(['enviado', 'intento']);
    await s.close();
  });

  it('empezar un formulario cuenta una vez, y abandonarlo avisa con el último campo', async ({ expect }) => {
    const s = await open({
      pages: {
        '*': '<form id="f"><input name="nombre"><input name="mail"><button type="button" id="ok">Ok</button></form>',
      },
      events: [
        {
          id: 's',
          name: 'form_start',
          ...custom,
          trigger: 'input',
          selector: '#f input',
          frequency: { max: 1, per: 'page' },
        },
        {
          id: 'a',
          name: 'form_done',
          eventType: 'custom',
          parameters: [],
          within: 60000,
          otherwise: { name: 'form_abandon' },
          steps: [
            {
              trigger: 'change',
              selector: '#f input',
              cleanup: { reset: 'self' },
              remember: [{ as: 'campo', source: 'attribute', value: 'name' }],
            },
            click('#ok'),
          ],
        },
      ],
    });
    await s.page.fill('[name=nombre]', 'x');
    await s.page.fill('[name=mail]', 'y');
    await s.page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await s.advance(61000);
    expect(await s.events()).toMatchObject([{ name: 'form_start' }, { name: 'form_abandon', campo: 'mail' }]);
    await s.close();
  });

  it('sesión: el tercer error, el ingreso y una salida que no deja nada', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<button id="bad">Mal</button><button id="in">Entrar</button><button id="out">Salir</button>' },
      events: [
        {
          id: 'n',
          name: 'cuenta',
          ...custom,
          ...click('#bad'),
          emit: false,
          remember: [{ as: 'errores', increment: 1, scope: 'session' }],
        },
        {
          id: 't',
          name: 'tercero',
          ...custom,
          ...click('#bad'),
          when: [{ value: { remembered: 'errores' }, atLeast: 3 }],
          frequency: { max: 1, per: 'session' },
        },
        {
          id: 'l',
          name: 'login',
          ...custom,
          trigger: 'storage-change',
          storageChangeConfig: { storageType: 'localStorage', key: 'session', path: 'user' },
        },
        {
          id: 'o',
          name: 'logout',
          ...custom,
          ...click('#out'),
          cleanup: { forget: 'all', reset: 'all', removeStorage: [{ storageType: 'localStorage', key: 'session' }] },
        },
        {
          id: 'w',
          name: 'nunca',
          eventType: 'custom',
          parameters: [],
          within: 1000,
          otherwise: { name: 'no_debe_salir' },
          steps: [click('#in'), click('#nada')],
        },
      ],
    });
    for (let i = 0; i < 3; i++) {
      await s.page.click('#bad');
      await s.page.waitForTimeout(600);
      expect(await s.names(0)).toEqual(i < 2 ? [] : ['tercero']);
    }
    await s.page.click('#in');
    await s.set('session', { user: 'x' });
    expect(await s.names(700)).toEqual(['tercero', 'login']);
    await s.page.click('#out');
    await s.advance(5000);
    expect(await s.names()).toEqual(['tercero', 'login', 'logout']);
    expect(
      await s.page.evaluate(() =>
        [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((key) => !/frequency/.test(key))
      )
    ).toEqual([]);
    await s.close();
  });

  it('sin consentimiento no mide, y al darlo sí', async ({ expect }) => {
    const when = [
      {
        any: [
          { value: { source: 'cookie', value: 'consent' }, contains: 'analytics' },
          { value: { source: 'localStorage', value: 'consent', capturedValue: 'analytics' }, equals: 'true' },
        ],
      },
    ];
    const s = await open({
      pages: { '*': '<button id="go">Ir</button>' },
      events: [{ id: 'c', name: 'clic', ...custom, ...click('#go'), when }],
    });
    await s.page.click('#go');
    expect(await s.names()).toEqual([]);
    await s.set('consent', { analytics: true });
    await s.page.waitForTimeout(600);
    await s.page.click('#go');
    expect(await s.names()).toEqual(['clic']);
    await s.page.evaluate(() => (localStorage.clear(), (document.cookie = 'consent=ads%2Canalytics')));
    await s.page.waitForTimeout(2000);
    await s.page.click('#go');
    expect(await s.names()).toEqual(['clic', 'clic']);
    await s.close();
  });

  it('un correo convertido con hash nunca sale en claro', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<input id="m" value="Ana@Correo.pe"><button id="go">Ir</button>' },
      events: [
        {
          id: 'h',
          name: 'lead',
          eventType: 'custom',
          ...click('#go'),
          parameters: [
            {
              key: 'user_hash',
              source: 'value',
              targetSelector: '#m',
              transform: [{ trim: true }, { lower: true }, { hash: true }],
            },
          ],
        },
      ],
    });
    await s.page.click('#go');
    const [event] = await s.events();
    expect(event.user_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      await s.page.evaluate(() => JSON.stringify((window as unknown as { dataLayer: unknown }).dataLayer))
    ).not.toMatch(/correo/i);
    await s.close();
  });

  it('lee lista, casilla, rótulo, conteo, atributo, etiquetas y variables', async ({ expect }) => {
    const page =
      '<select id="s"><option>Uno</option><option selected>Dos</option></select><input type="checkbox" id="k" checked><dl><dt>Total</dt><dd>S/ 40</dd></dl><i class="x"></i><i class="x"></i><a id="go" aria-label="Seguir" href="#">Ir</a>';
    const s = await open({
      path: '/es/planes?ref=mail',
      pages: { '*': page },
      before: () =>
        Object.assign(window, {
          app: { user: { plan: 'oro' } },
          dataLayer: [
            { event: 'cart', cart: { total: 7 } },
            { event: 'otro', cart: { total: 99 } },
          ],
        }),
      events: [
        {
          id: 'r',
          name: 'lee',
          eventType: 'custom',
          ...click('#go'),
          parameters: [
            { key: 'opcion', source: 'selectedText', targetSelector: '#s' },
            { key: 'marcada', source: 'checked', targetSelector: '#k' },
            { key: 'total', source: 'labelValue', value: 'Total' },
            { key: 'cuantos', source: 'count', value: '.x' },
            { key: 'aria', source: 'attribute', value: 'aria-label' },
            { key: 'plan', source: 'windowVariable', value: 'app.user.plan' },
            { key: 'carro', source: 'dataLayer', value: 'cart.total', dataLayerEvent: 'cart' },
            { key: 'desde', source: 'urlParam', value: 'ref' },
            { key: 'idioma', source: 'pathSegment', value: 0 },
            { key: 'ultimo', source: 'pathSegment', value: -1 },
          ],
        },
      ],
    });
    await s.page.click('#go');
    expect(await s.events()).toMatchObject([
      {
        opcion: 'dos',
        total: 40,
        cuantos: 2,
        aria: 'seguir',
        plan: 'oro',
        carro: 7,
        desde: 'mail',
        idioma: 'es',
        ultimo: 'planes',
      },
    ]);
    expect(String((await s.events())[0].marcada)).toBe('true');
    await s.close();
  });

  it('teclado, copiar, pegar y puntero, solo sobre su elemento', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<input id="q" value="abc"><p id="p">Texto</p><b id="h">Ayuda</b>' },
      events: [
        { id: 'k', name: 'buscar', ...custom, trigger: 'keydown', selector: '#q', keyConfig: { key: 'Enter' } },
        { id: 'c', name: 'copia', ...custom, trigger: 'copy', selector: '#q' },
        { id: 'v', name: 'pega', ...custom, trigger: 'paste', selector: '#q' },
        { id: 'm', name: 'ayuda', ...custom, trigger: 'mouseover', selector: '#h' },
      ],
    });
    await s.page.press('#q', 'a');
    await s.page.press('#q', 'Enter');
    await s.page.locator('#q').selectText();
    await s.page.evaluate(() => {
      for (const type of ['copy', 'paste'])
        document
          .getElementById(type === 'copy' ? 'q' : 'p')!
          .dispatchEvent(new ClipboardEvent(type, { bubbles: true }));
    });
    await s.page.hover('#p');
    await s.page.hover('#h');
    expect(await s.names()).toEqual(['buscar', 'copia', 'ayuda']);
    await s.close();
  });

  it('avance de la página: cada marca una vez por ruta, también si la ruta anterior no contaba', async ({ expect }) => {
    const depth = (percent: number) => ({
      id: `d${percent}`,
      name: `scroll_${percent}`,
      ...custom,
      trigger: 'scroll-depth',
      scrollConfig: { percent },
      filters: { pageFilter: { enabled: true, paths: ['/nota'], matchType: 'contains' } },
    });
    const s = await open({
      path: '/inicio',
      pages: { '*': '<div style="height:5000px"></div>' },
      events: [depth(25), depth(90)],
    });
    const scroll = (part: number) =>
      s.page.evaluate(
        (value) => window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * value),
        part
      );
    await scroll(1);
    expect(await s.names()).toEqual([]);
    await scroll(0);
    await s.push('/nota/1');
    await scroll(0.3);
    expect(await s.names()).toEqual(['scroll_25']);
    await scroll(1);
    expect(await s.names()).toEqual(['scroll_25', 'scroll_90']);
    await scroll(0.5);
    expect(await s.names()).toEqual(['scroll_25', 'scroll_90']);
    await s.close();
  });

  it('tiempo a la vista, temporizador, salida y algo que desaparece', async ({ expect }) => {
    const s = await open({
      pages: {
        '*': '<p id="hero">Hola</p><p id="lejos" style="margin-top:4000px">Lejos</p><div id="load">Cargando</div>',
      },
      events: [
        { id: 'h', name: 'visto', ...custom, trigger: 'visible-time', selector: '#hero', visibleConfig: { ms: 700 } },
        { id: 'l', name: 'lejos', ...custom, trigger: 'visible-time', selector: '#lejos', visibleConfig: { ms: 700 } },
        { id: 't', name: 'tiempo', ...custom, trigger: 'timer', timerConfig: { ms: 300 } },
        { id: 'r', name: 'cargo', ...custom, trigger: 'element-removed', selector: '#load' },
        { id: 'x', name: 'salida', ...custom, trigger: 'page-leave' },
      ],
    });
    expect(await s.names(0)).not.toContain('cargo');
    await s.page.evaluate(() => document.getElementById('load')!.remove());
    expect((await s.names(2500)).sort()).toEqual(['cargo', 'tiempo', 'visto']);
    await s.page.evaluate(
      () => (
        window.dispatchEvent(new PageTransitionEvent('pagehide')),
        window.dispatchEvent(new PageTransitionEvent('pagehide'))
      )
    );
    expect((await s.names()).filter((name) => name === 'salida')).toHaveLength(1);
    await s.close();
  });

  it('un dato que llega tarde: espera, y si no llega no sale', async ({ expect }) => {
    const page =
      '<button id="a" onclick="setTimeout(()=>out.textContent=\'P-77\',300)">A</button><button id="b">B</button><p id="out"></p><p id="nunca"></p>';
    const wait = (selector: string) => ({ source: 'innerText', targetSelector: selector, timeoutMs: 3000 });
    const s = await open({
      pages: { '*': page },
      events: [
        {
          id: 'a',
          name: 'llega',
          eventType: 'custom',
          ...click('#a'),
          waitFor: wait('#out'),
          parameters: [{ key: 'ref', source: 'innerText', targetSelector: '#out' }],
        },
        { id: 'b', name: 'no_llega', ...custom, ...click('#b'), waitFor: wait('#nunca') },
      ],
    });
    await s.page.click('#a');
    await s.page.click('#b');
    expect(await s.events(4000)).toMatchObject([{ name: 'llega', ref: 'P-77' }]);
    expect(await s.reasons('b')).toEqual(['waitFor']);
    await s.close();
  });

  it('memoria: la de página se pierde al recargar, la de sesión sigue y la vencida no', async ({ expect }) => {
    const read = (as: string) => ({ key: as, source: 'remembered', value: as, default: 'nada' });
    const s = await open({
      pages: { '*': '<button id="w">Guardar</button><button id="r">Leer</button>' },
      events: [
        {
          id: 'w',
          name: 'w',
          ...custom,
          ...click('#w'),
          emit: false,
          remember: [
            { as: 'pag', source: 'fixed', value: 'p', scope: 'page' },
            { as: 'ses', source: 'fixed', value: 's', scope: 'session' },
            { as: 'usr', source: 'fixed', value: 'u', expiresMs: 60000 },
          ],
        },
        {
          id: 'r',
          name: 'lee',
          eventType: 'custom',
          ...click('#r'),
          parameters: [read('pag'), read('ses'), read('usr')],
        },
      ],
    });
    await s.page.click('#w');
    await s.page.click('#r');
    expect(await s.events()).toMatchObject([{ pag: 'p', ses: 's', usr: 'u' }]);
    await s.page.reload();
    await s.advance(61000);
    await s.page.click('#r');
    expect(await s.events()).toMatchObject([{ pag: 'nada', ses: 's', usr: 'nada' }]);
    await s.close();
  });

  it('varios triggers: cualquiera, todos y en orden, con señales de cualquier tipo', async ({ expect }) => {
    const multi = (id: string, mode: string, triggers: object[]) => ({
      id,
      name: id,
      ...custom,
      multiTriggerMode: mode,
      triggers,
    });
    const s = await open({
      pages: { '*': '<button id="a">A</button><button id="b">B</button><input id="q"><div id="load"></div>' },
      events: [
        multi('cualquiera', 'or', [
          { id: '1', trigger: 'keydown', selector: '#q', keyConfig: { key: 'Enter' } },
          { id: '2', ...click('#nada') },
        ]),
        multi('todos', 'and', [
          { id: '1', trigger: 'element-removed', selector: '#load' },
          { id: '2', ...click('#b') },
        ]),
        multi('orden', 'sequence', [
          { id: '1', ...click('#a') },
          { id: '2', ...click('#b') },
        ]),
        multi('reloj', 'or', [{ id: '1', trigger: 'timer', timerConfig: { ms: 300 } }]),
      ],
    });
    await s.page.press('#q', 'x');
    await s.page.click('#b');
    expect(await s.names(600)).toEqual(['reloj']);
    await s.page.press('#q', 'Enter');
    expect(await s.names(0)).toEqual(['reloj', 'cualquiera']);
    await s.page.evaluate(() => document.getElementById('load')!.remove());
    await s.page.click('#a');
    await s.page.waitForTimeout(600);
    await s.page.click('#b');
    expect((await s.names(900)).sort()).toEqual(['cualquiera', 'orden', 'reloj', 'todos']);
    await s.close();
  });

  it('volver con «Atrás» a una página guardada cuenta otra vista', async ({ expect }) => {
    const s = await open({
      pages: { '*': '' },
      events: [
        {
          id: 'v',
          name: 'vista',
          eventType: 'custom',
          trigger: 'page-view',
          parameters: [{ key: 'n', source: 'generatedId' }],
        },
      ],
    });
    await s.page.evaluate(
      () => (
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })),
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      )
    );
    expect(await s.names()).toEqual(['vista', 'vista']);
    await s.close();
  });

  it('una página cargada por adelantado no cuenta hasta que la persona la abre', async ({ expect }) => {
    const s = await open({
      pages: { '*': '<p id="p">Hola</p>' },
      before: () =>
        Object.defineProperty(document, 'prerendering', {
          configurable: true,
          get: () => !(window as unknown as { abierta?: boolean }).abierta,
        }),
      events: [
        { id: 'v', name: 'vista', ...custom, trigger: 'page-view' },
        { id: 'e', name: 'visible', ...custom, trigger: 'element-visible', selector: '#p' },
      ],
    });
    expect(await s.names()).toEqual([]);
    await s.page.evaluate(() => {
      Object.assign(window, { abierta: true });
      document.dispatchEvent(new Event('prerenderingchange'));
    });
    expect((await s.names()).sort()).toEqual(['visible', 'vista']);
    await s.close();
  });
});
