/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano) y manipulan globals del navegador (window.tracker, dataLayer)
// que no tienen tipos propios del lado del SDK.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { type Browser, type Page } from 'playwright';
import { closeBrowser, defaultLauncher } from '../src/browser/sessions.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Endurecimiento del SDK (v1.2.0) — los tres caminos que estaban sin cobertura:
 *  - navegacion SPA: `replaceState` tambien cuenta, y TODOS los eventos con
 *    `spa: true` reciben la navegacion (antes la guardia del parche hacia que
 *    solo el primero lo hiciera);
 *  - storage que no se puede usar (cuota llena / navegador con privacidad
 *    estricta): el evento igual llega al dataLayer y la dedup persistente cae
 *    a memoria en vez de abortar el envio;
 *  - `element-visible` cuyo elemento aparece DESPUES del registro (antes el
 *    selector se resolvia una sola vez, al registrar, y quedaba sin observar).
 */

const SDK_PATH = fileURLToPath(new URL('../../sdk/tracking-sdk.js', import.meta.url));
const PAGE_PATH = '/sdk-hardening';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pageUrl() {
  return `http://127.0.0.1:51999${PAGE_PATH}`;
}

async function servePage(page: Page, body = '<button id="go">Ir</button>') {
  await page.route(
    (url) => url.pathname === PAGE_PATH,
    (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head></head><body>${body}</body></html>`,
      })
  );
}

const trackedNames = (page: Page) =>
  page.evaluate(() =>
    (window as any).dataLayer
      .filter((entry: any) => entry.event === 'custom.track')
      .map((entry: any) => entry.event_name)
  );

describe('SDK - endurecimiento (storage, SPA y visibilidad dinamica)', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await defaultLauncher();
    // 240s y no 120s: lanzar Chromium tarda mucho más con la máquina cargada
    // (una corrida completa de la suite + los Chromium del QA en paralelo
    // hicieron que el hook venciera y la suite entera figurara como fallida,
    // aunque los 11 tests pasan solos).
  }, 240_000);

  afterAll(async () => {
    if (browser) await closeBrowser(browser);
  }, 120_000);

  it.each([
    ['un trigger', { trigger: 'click', selector: 'a.examen' }],
    [
      'varios triggers',
      { trigger: 'click', triggers: [{ id: 't1', trigger: 'click', selector: 'a.examen' }], multiTriggerMode: 'or' },
    ],
  ])('con %s, un clic que cambia de ruta sin recargar se mide en la página donde ocurrió', async (_name, trigger) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(
      page,
      '<div id="app"><section class="portada"><a class="examen" href="/quiz">Tomar el examen</a></section></div>'
    );
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });
    await page.evaluate(
      ({ trigger, path }) => {
        const w = window as any;
        // Como un enrutador de React: navega y vuelve a dibujar desde la raíz de la app, y además frena el evento.
        const app = document.getElementById('app')!;
        app.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          history.pushState({}, '', '/quiz');
          app.innerHTML = '<h1>Examen</h1>';
        });
        w.tracker.registerEvent({
          id: 'examen',
          name: 'button_click',
          eventType: 'custom',
          ...trigger,
          filters: {
            pageFilter: { enabled: true, paths: [path], matchType: 'exact' },
            sectionFilter: { enabled: true, selectors: ['.portada'] },
          },
          parameters: [
            { id: 'p1', key: 'option', source: 'innerText', triggerId: 't1' },
            { id: 'p2', key: 'page', source: 'pagePath', triggerId: 't1' },
          ],
        });
      },
      { trigger, path: PAGE_PATH }
    );
    await page.click('a.examen');
    await sleep(300);
    expect(new URL(page.url()).pathname).toBe('/quiz');
    const sent = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track')
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      event_name: 'button_click',
      event_data: { option: 'tomar el examen', page: PAGE_PATH },
    });
    await context.close();
  });

  it('replaceState tambien dispara, y todos los eventos spa reciben cada navegacion', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      const w = window as any;
      const spaFilter = { pageFilter: { enabled: false, spa: true } };
      w.tracker.registerEvent({
        id: 'pv_a',
        name: 'Vista A',
        eventType: 'custom',
        trigger: 'page-view',
        filters: spaFilter,
        parameters: [],
      });
      w.tracker.registerEvent({
        id: 'pv_b',
        name: 'Vista B',
        eventType: 'custom',
        trigger: 'page-view',
        filters: spaFilter,
        parameters: [],
      });
    });

    // La vista inicial tambien dispara (una vez por evento). Antes un evento
    // con `spa: true` no disparaba NADA hasta la primera navegacion del
    // historial: la vista inicial quedaba sin trackear.
    expect(await trackedNames(page)).toEqual(['vista_a', 'vista_b']);

    // Mismo nombre y payload dentro de la ventana de 2s del despacho: se
    // deduplica (el pushState inmediato al arranque no suma).
    await page.evaluate(() => history.pushState({}, '', '/vista-1'));
    expect(await trackedNames(page)).toEqual(['vista_a', 'vista_b']);

    await sleep(2100);
    await page.evaluate(() => history.replaceState({}, '', '/vista-2'));
    expect(await trackedNames(page)).toEqual(['vista_a', 'vista_b', 'vista_a', 'vista_b']);

    // El parche no se acumula: una navegacion mas sigue sumando uno por evento.
    await sleep(2100);
    await page.evaluate(() => history.pushState({}, '', '/vista-3'));
    expect(await trackedNames(page)).toHaveLength(6);

    const native = await page.evaluate(() => {
      const pushReturnsUndefined = history.pushState({}, '', '/vista-4') === undefined;
      return { path: location.pathname, pushReturnsUndefined };
    });
    expect(native.path).toBe('/vista-4');
    expect(native.pushReturnsUndefined).toBe(true);
    await context.close();
  }, 120_000);

  it('con el storage lleno el evento igual llega al dataLayer y la dedup persistente cae a memoria', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);
    await page.addInitScript(() => {
      Storage.prototype.setItem = function () {
        throw new DOMException('simulado: cuota llena', 'QuotaExceededError');
      };
    });
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'click_go',
        name: 'Click Go',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
        duplicateConfig: { enabled: true, timeout: 60_000, persistence: 'localStorage' },
      });
    });

    await page.click('#go');
    expect(await trackedNames(page)).toEqual(['click_go']);

    // Pasada la ventana de dedup de clicks (500ms) pero dentro de la ventana
    // del duplicateConfig (60s): el segundo click se bloquea igual, porque el
    // registro en memoria reemplaza a la escritura que el storage rechazo.
    await sleep(600);
    await page.click('#go');
    expect(await trackedNames(page)).toEqual(['click_go']);
    await context.close();
  }, 120_000);

  it('page-view: la vista inicial se dispara una sola vez, incluso si el visitante rebota antes de load', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);

    // El SDK y el registro corren con readyState 'loading' (antes de load), y
    // se simula el rebote: la pestana se oculta antes de que llegue `load`.
    await page.addInitScript({ path: SDK_PATH });
    await page.addInitScript(() => {
      (window as any).tracker.registerEvent({
        id: 'pv_rebote',
        name: 'Vista Rebote',
        eventType: 'custom',
        trigger: 'page-view',
        filters: { pageFilter: { enabled: false } },
        parameters: [],
      });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await page.goto(pageUrl());
    await sleep(400);

    // Ni cero (el rebote se captura) ni dos (el `load` posterior no duplica).
    expect(await trackedNames(page)).toEqual(['vista_rebote']);
    await context.close();
  }, 120_000);

  it('convierte numeros sin asumir locale: EU y US dan el mismo resultado', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<button id="go">Ir</button>');
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'precios',
        name: 'Precios',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [
          { name: 'eu', paramType: 'event_data', source: 'fixed', value: '1.234,56' },
          { name: 'us', paramType: 'event_data', source: 'fixed', value: '1,234.56' },
          { name: 'eu_decimal', paramType: 'event_data', source: 'fixed', value: '12,50' },
          { name: 'miles', paramType: 'event_data', source: 'fixed', value: '1.234.567' },
          { name: 'ambiguo_3', paramType: 'event_data', source: 'fixed', value: '1.234' },
          { name: 'mal_formado', paramType: 'event_data', source: 'fixed', value: '1.2.3' },
        ],
      });
    });
    await page.click('#go');

    const eventData = await page.evaluate(
      () =>
        (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_data)[0]
    );

    // El formato europeo deja de romperse en silencio (antes "1.234,56" daba
    // 1.23 y "12,50" daba 1250). El caso de 3 dígitos es ambiguo a propósito:
    // se asume agrupador de miles; un formato irreconocible se deja intacto.
    expect(eventData).toEqual({
      eu: 1234.56,
      us: 1234.56,
      eu_decimal: 12.5,
      miles: 1234567,
      ambiguo_3: 1234,
      mal_formado: '1.2.3',
    });
    await context.close();
  }, 120_000);

  it('page-view sin parametros del DOM dispara en DOMContentLoaded, sin esperar load', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<button id="go">Ir</button><img src="/lento.png" alt="">');
    await page.route(
      (url) => url.pathname === '/lento.png',
      async (route) => {
        await sleep(2500);
        await route.fulfill({ contentType: 'image/png', body: Buffer.alloc(0) });
      }
    );

    await page.addInitScript({ path: SDK_PATH });
    await page.addInitScript(() => {
      (window as any).tracker.registerEvent({
        id: 'pv_fixed',
        name: 'Vista Fixed',
        eventType: 'custom',
        trigger: 'page-view',
        filters: { pageFilter: { enabled: false } },
        parameters: [{ name: 'seccion', paramType: 'event_data', source: 'fixed', value: 'home' }],
      });
    });

    await page.goto(pageUrl(), { waitUntil: 'commit' });
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 10_000 }
    );

    // Llegó con el DOM ya parseado pero sin esperar la imagen lenta.
    const estado = await page.evaluate(() => ({
      readyState: document.readyState,
      names: (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name),
    }));
    expect(estado.readyState).toBe('interactive');
    expect(estado.names).toEqual(['vista_fixed']);
    await context.close();
  }, 120_000);

  it('page-view con parametros del DOM espera a load (no dispara antes de tiempo)', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<div id="txt">Hola</div><img src="/lento.png" alt="">');
    await page.route(
      (url) => url.pathname === '/lento.png',
      async (route) => {
        await sleep(2500);
        await route.fulfill({ contentType: 'image/png', body: Buffer.alloc(0) });
      }
    );

    await page.addInitScript({ path: SDK_PATH });
    await page.addInitScript(() => {
      (window as any).tracker.registerEvent({
        id: 'pv_dom',
        name: 'Vista Dom',
        eventType: 'custom',
        trigger: 'page-view',
        filters: { pageFilter: { enabled: false } },
        parameters: [{ name: 'titulo', paramType: 'event_data', source: 'innerText', value: '#txt' }],
      });
    });

    await page.goto(pageUrl(), { waitUntil: 'commit' });
    await sleep(800);
    const antes = await page.evaluate(() => ({
      readyState: document.readyState,
      names: (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name),
    }));
    // Sigue en DOMContentLoaded (la imagen demora `load`) y todavía NO disparó:
    // el evento lee texto del DOM, así que espera a que la página cargue.
    expect(antes.readyState).toBe('interactive');
    expect(antes.names).toEqual([]);

    await page.waitForFunction(() => document.readyState === 'complete', null, { timeout: 15_000 });
    await page.waitForFunction(
      () => (window as any).dataLayer.some((entry: any) => entry.event === 'custom.track'),
      null,
      { timeout: 5_000 }
    );
    const despues = await page.evaluate(
      () =>
        (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_data)[0]
    );
    // `normalizeVal` baja a minúscula los campos que no son ids (comportamiento
    // existente del despacho, no de este cambio).
    expect(despues.titulo).toBe('hola');
    await context.close();
  }, 120_000);

  it('page-view: con un load demorado de verdad, el rebote igual deja el evento antes de que cargue', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<button id="go">Ir</button><img src="/lento.png" alt="">');
    // `load` no puede completarse hasta que esta imagen termine (demora real).
    await page.route(
      (url) => url.pathname === '/lento.png',
      async (route) => {
        await sleep(2500);
        await route.fulfill({ contentType: 'image/png', body: Buffer.alloc(0) });
      }
    );

    await page.addInitScript({ path: SDK_PATH });
    await page.addInitScript(() => {
      (window as any).tracker.registerEvent({
        id: 'pv_bounce_real',
        name: 'Vista Bounce Real',
        eventType: 'custom',
        trigger: 'page-view',
        filters: { pageFilter: { enabled: false } },
        // Lee el contenido: por eso espera `load`, y solo el respaldo del rebote puede adelantarlo.
        parameters: [{ key: 'boton', source: 'innerText', targetSelector: '#go' }],
      });
      // Rebote: la pestana se oculta antes de que `load` llegue.
      document.addEventListener('DOMContentLoaded', () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });

    await page.goto(pageUrl(), { waitUntil: 'commit' });
    await sleep(300);

    const duranteCarga = await page.evaluate(() => ({
      readyState: document.readyState,
      names: (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name),
    }));

    // El evento ya esta, y la pagina TODAVIA no termino de cargar: no pudo
    // venir del `load`, vino del fallback de visibilitychange.
    expect(duranteCarga.readyState).not.toBe('complete');
    expect(duranteCarga.names).toEqual(['vista_bounce_real']);

    // Y cuando el `load` finalmente llega, no se duplica.
    await page.waitForFunction(() => document.readyState === 'complete', null, { timeout: 15_000 });
    expect(await trackedNames(page)).toEqual(['vista_bounce_real']);
    await context.close();
  }, 120_000);

  it('hashea user_id normalizado (lowercase + trim), igual que Google Ads/Meta', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<div id="src" style="height:40px" data-email="  User@Example.COM ">Cargar</div>');
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'captura_email',
        name: 'Captura Email',
        eventType: 'custom',
        trigger: 'click',
        selector: '#src',
        parameters: [{ name: 'user_id', paramType: 'event_data', source: 'data-attribute', value: 'email' }],
      });
    });
    await page.click('#src');

    const eventData = await page.evaluate(
      () =>
        (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_data)[0]
    );

    expect(eventData.user_id).toBe(sha256('user@example.com'));
    // El valor crudo (con mayusculas y espacios) NO es el que se publica.
    expect(eventData.user_id).not.toBe(sha256('  User@Example.COM '));
    await context.close();
  }, 120_000);

  it('hashea userId y un user_id numerico, y descarta un identificador que no es texto ni numero', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      (window as any).tracker.track('login', {
        userId: '  User@Example.COM ',
        perfil: { user_id: 12345, nivel: 'oro' },
        cuenta: { userid: { id: 'x' }, plan: 'pro' },
      });
    });

    const eventData = await page.evaluate(
      () =>
        (window as any).dataLayer
          .filter((entry: any) => entry.event === 'custom.track')
          .map((entry: any) => entry.event_data)[0]
    );

    // `toSnakeCase` no separa camelCase: `userId` llega como `userid`.
    expect(eventData.userid).toBe(sha256('user@example.com'));
    expect(eventData.perfil.user_id).toBe(sha256('12345'));
    expect(JSON.stringify(eventData)).not.toContain('12345');
    expect(eventData.cuenta.userid).toBeUndefined();
    expect(eventData.cuenta.plan).toBe('pro');
    await context.close();
  }, 120_000);

  it('un solo cambio en el storage dispara cada evento una vez (setItem se parchea una sola vez)', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    // Dos eventos distintos escuchando el MISMO storage y la misma clave.
    await page.evaluate(() => {
      const w = window as any;
      const storageChangeConfig = { storageType: 'localStorage', key: 'pref' };
      w.tracker.registerEvent({
        id: 's1',
        name: 'Storage Uno',
        eventType: 'custom',
        trigger: 'storage-change',
        storageChangeConfig,
        parameters: [],
      });
      w.tracker.registerEvent({
        id: 's2',
        name: 'Storage Dos',
        eventType: 'custom',
        trigger: 'storage-change',
        storageChangeConfig,
        parameters: [],
      });
    });

    // Una sola escritura del sitio (no dispara 'storage' nativo en la misma pestana).
    await page.evaluate(() => localStorage.setItem('pref', 'oscuro'));
    const names = await page.evaluate(() =>
      (window as any).dataLayer
        .filter((entry: any) => entry.event === 'custom.track')
        .map((entry: any) => entry.event_name)
    );

    // Con el parche duplicado cada evento salia dos veces.
    expect(names).toEqual(['storage_uno', 'storage_dos']);
    await context.close();
  }, 120_000);

  it('una referencia guardada a window.tracker antes del arranque sigue funcionando despues (stub y objeto de despacho)', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page);
    await page.addInitScript(() => {
      const w = window as any;
      w.trackerQueue = w.trackerQueue || [];
      w.tracker = w.tracker || {
        registerEvent: (cfg: unknown) => w.trackerQueue.push(['register', cfg]),
        track: (name: string, data: unknown) => w.trackerQueue.push(['track', name, data]),
        ecommerce: (name: string, data: unknown, eco: unknown) => w.trackerQueue.push(['ecommerce', name, data, eco]),
      };
      // Patrón real: el sitio guarda la referencia antes de que el SDK cargue.
      w.__refGuardada = w.tracker;
    });
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    // (a) la referencia guardada apunta al provisorio del snippet y se usa
    // DESPUES del arranque: debe aplicarse al engine, no perderse en la cola.
    await page.evaluate(() => {
      (window as any).__refGuardada.registerEvent({
        id: 'desde_stub',
        name: 'Desde Stub',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
    });
    await page.click('#go');
    expect(await trackedNames(page)).toEqual(['desde_stub']);

    // (b) la referencia guardada apunta al objeto de despacho del propio SDK
    // (a lo que apuntaba window.tracker antes de que el engine lo reemplace).
    await sleep(600);
    await page.evaluate(() => {
      (window as any).tracker._dispatcher.registerEvent({
        id: 'desde_despacho',
        name: 'Desde Despacho',
        eventType: 'custom',
        trigger: 'click',
        selector: '#go',
        parameters: [],
      });
    });
    await page.click('#go');
    expect(await trackedNames(page)).toEqual(['desde_stub', 'desde_despacho']);
    await context.close();
  }, 120_000);

  it('element-visible observa un elemento que aparece despues del registro, sin ensuciar el DOM', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await servePage(page, '<div id="host"></div>');
    await page.goto(pageUrl());
    await page.addScriptTag({ path: SDK_PATH });

    await page.evaluate(() => {
      (window as any).tracker.registerEvent({
        id: 'late_visible',
        name: 'Bloque Tardio',
        eventType: 'custom',
        trigger: 'element-visible',
        selector: '#late',
        parameters: [],
      });
    });

    // El elemento no existia al registrar: entra por mutacion del DOM.
    await page.evaluate(() => {
      const el = document.createElement('div');
      el.id = 'late';
      el.textContent = 'aparece despues';
      el.style.height = '50px';
      document.getElementById('host')?.appendChild(el);
    });

    const seen = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const started = Date.now();
          const check = () => {
            const list = (window as any).dataLayer
              .filter((entry: any) => entry.event === 'custom.track')
              .map((entry: any) => entry.event_name);
            if (list.length > 0 || Date.now() - started > 3000) resolve(list);
            else setTimeout(check, 50);
          };
          check();
        })
    );

    expect(seen).toEqual(['bloque_tardio']);
    const stamped = await page.evaluate(() => document.querySelectorAll('[data-tracker-bound-late_visible]').length);
    expect(stamped).toBe(0);
    await context.close();
  }, 120_000);
});
