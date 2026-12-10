/* eslint-disable @typescript-eslint/no-explicit-any */
// Los tests de este archivo corren contra el SDK real (JS plano) y manipulan
// globals del navegador (window.tracker, dataLayer) que no tienen tipos.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type ConsoleMessage, type Page } from 'playwright';

/**
 * Seguridad de los links de QA manual (`?tracker_qa=`) y de selección visual
 * (`?tracker_pick=`):
 *  - el payload de QA solo se honra si el BACKEND confirma la firma (el módulo
 *    la manda a `POST /api/qa-links/verify` antes de registrar nada);
 *  - el panel de selección manda su resultado a NUESTRO origen, nunca al
 *    `submitUrl` que venga en el link (ese era el vector de exfiltración).
 */
const SDK_PATH = fileURLToPath(new URL('../../../sdk/tracking-sdk.js', import.meta.url));
const QA_PATH = fileURLToPath(new URL('../../../sdk/tracker-qa.js', import.meta.url));

/** Mismo reemplazo que `sdk/build.cjs` en el build: el módulo necesita el origen del backend. */
const API_ORIGIN = 'http://127.0.0.1:51999';
const QA_MODULE = readFileSync(QA_PATH, 'utf8').split('__TRACKER_API_ORIGIN__').join(API_ORIGIN);
/** Build de escritorio: sin origen inyectado, el módulo usa el Worker del que se cargó. */
const QA_MODULE_DESKTOP = readFileSync(QA_PATH, 'utf8');

const PAGE_PATH = '/qa-seguridad';
const pageUrl = (query = '') => `${API_ORIGIN}${PAGE_PATH}${query}`;
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

async function serve(page: Page, body = '<button id="go">Ir</button>', module = QA_MODULE) {
  await page.route(
    (url) => url.pathname === PAGE_PATH,
    (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head></head><body>${body}</body></html>`,
      })
  );
  await page.route(
    (url) => url.pathname.endsWith('/tracker-qa.js'),
    (route) => route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: module })
  );
}

/** El SDK se carga como en producción: desde el Worker del espacio, que también sirve el módulo de overlays (mismo origen). */
const SPACE = 'https://gtm-agent-demo-1a2b3c4d.cuenta.workers.dev';
async function loadSdk(page: Page) {
  await page.route(`${SPACE}/sdk/v1/tracking-sdk.js`, (route) =>
    route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: readFileSync(SDK_PATH, 'utf8') }));
  await page.addScriptTag({ url: `${SPACE}/sdk/v1/tracking-sdk.js` });
}

describe('SDK - seguridad de los links de QA y de selección visual', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  }, 120_000);

  it('QA: con la firma verificada por el backend, registra el evento y muestra el panel', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const warnings: string[] = [];
    page.on('console', (m: ConsoleMessage) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });
    await serve(page);

    const verificaciones: unknown[] = [];
    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      async (route) => {
        verificaciones.push(JSON.parse(route.request().postData() || '{}'));
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) });
      }
    );

    const eventConfig = { id: 'click_hero_qa', name: 'Click Hero', eventType: 'custom', trigger: 'click', selector: '#go', parameters: [] };
    const payload = { baseUrl: `${API_ORIGIN}${PAGE_PATH}`, expectedEvent: 'Click Hero', eventConfig, exp: Date.now() + 60_000 };
    await page.goto(pageUrl(`?tracker_qa=${b64({ p: payload, s: 'firma-valida' })}`));
    await loadSdk(page);
    await page.waitForFunction(() => !!document.getElementById('tracker-qa-panel-host'), null, { timeout: 10_000 });
    await page.click('#go');

    const names = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'custom.track').map((entry: any) => entry.event_name)
    );
    expect(names).toEqual(['click_hero']);
    // Se verificó ANTES de registrar: la firma viajó al backend tal cual vino.
    expect(verificaciones).toHaveLength(1);
    expect(verificaciones[0]).toMatchObject({ signature: 'firma-valida', payload: { expectedEvent: 'Click Hero' } });
    expect(warnings).toEqual([]);
    await context.close();
  }, 120_000);

  it('escritorio: verifica contra el Worker del que se cargó, con el id de la clave', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await serve(page, undefined, QA_MODULE_DESKTOP);

    const verificaciones: Array<{ url: string; body: any }> = [];
    await page.route(`${SPACE}/qa/verify`, async (route) => {
      verificaciones.push({ url: route.request().url(), body: JSON.parse(route.request().postData() || '{}') });
      await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ valid: true }) });
    });
    let alBackend = 0;
    await page.route((url) => url.pathname === '/api/qa-links/verify', (route) => {
      alBackend++;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) });
    });

    const eventConfig = { id: 'click_hero_qa', name: 'Click Hero', eventType: 'custom', trigger: 'click', selector: '#go', parameters: [] };
    const payload = { baseUrl: `${API_ORIGIN}${PAGE_PATH}`, expectedEvent: 'Click Hero', eventConfig, exp: Date.now() + 60_000 };
    await page.goto(pageUrl(`?tracker_qa=${b64({ p: payload, s: 'firma', k: 'clave-del-equipo' })}`));
    await loadSdk(page);
    await page.waitForFunction(() => !!document.getElementById('tracker-qa-panel-host'), null, { timeout: 10_000 });

    expect(alBackend).toBe(0);
    expect(verificaciones).toHaveLength(1);
    expect(verificaciones[0]!.body).toEqual({ payload, signature: 'firma', keyId: 'clave-del-equipo' });
    await context.close();
  }, 120_000);

  it('escritorio: la selección va al Worker del espacio con el sobre firmado tal como llegó', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await serve(page, undefined, QA_MODULE_DESKTOP);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };
    await page.route(`${SPACE}/qa/verify`, (route) =>
      route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ valid: true }) }));
    const envios: Array<{ url: string; body: any }> = [];
    await page.route(`${SPACE}/qa/picks/**`, (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      envios.push({ url: route.request().url(), body: JSON.parse(route.request().postData() || '{}') });
      return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ recorded: true }) });
    });

    const payload = {
      id: 'pick-1',
      triggerType: 'click',
      purpose: 'validate',
      draftEventConfig: { id: 'click_hero', name: 'Click Hero', eventType: 'custom', trigger: 'click', selector: '#go', parameters: [] },
      exp: Date.now() + 60_000,
    };
    await page.goto(pageUrl(`?tracker_pick=${b64({ p: payload, s: 'firma', k: 'clave-del-equipo' })}`));
    await loadSdk(page);
    await page.waitForSelector('#tracker-pick-panel-host');
    await page.click('#go');
    await page.waitForSelector('#tracker-pick-panel-host #pick-confirm', { timeout: 10_000 });
    await page.click('#tracker-pick-panel-host #pick-confirm');
    await page.waitForTimeout(600);

    expect(envios).toHaveLength(1);
    expect(envios[0]!.url).toBe(`${SPACE}/qa/picks/pick-1`);
    expect(envios[0]!.body).toMatchObject({ payload, signature: 'firma', keyId: 'clave-del-equipo', result: expect.any(Object) });
    expect(envios[0]!.body.payload.submitUrl).toBeUndefined();
    await context.close();
  }, 120_000);

  it('QA: un link SIN firma (formato viejo) se ignora y avisa por consola', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const warnings: string[] = [];
    page.on('console', (m: ConsoleMessage) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });
    await serve(page);

    let verificaciones = 0;
    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      (route) => {
        verificaciones++;
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) });
      }
    );

    const payload = { expectedEvent: 'Click Hero', eventConfig: { id: 'evt-1', name: 'Click Hero', trigger: 'click' } };
    await page.goto(pageUrl(`?tracker_qa=${b64(payload)}`));
    await loadSdk(page);
    await page.waitForTimeout(400);

    const host = await page.evaluate(() => !!document.getElementById('tracker-qa-panel-host'));
    expect(host).toBe(false);
    expect(verificaciones).toBe(0);
    expect(warnings.some((w) => w.includes('sin firma'))).toBe(true);
    await context.close();
  }, 120_000);

  it('QA: si el backend rechaza la firma, no registra nada ni muestra panel', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const warnings: string[] = [];
    page.on('console', (m: ConsoleMessage) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });
    await serve(page);

    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: false }) })
    );

    const payload = {
      baseUrl: `${API_ORIGIN}${PAGE_PATH}`,
      expectedEvent: 'Compra Fabricada',
      eventConfig: { id: 'fake', name: 'Compra Fabricada', eventType: 'ecommerce', trigger: 'click', selector: '#go' },
      exp: Date.now() + 60_000,
    };
    await page.goto(pageUrl(`?tracker_qa=${b64({ p: payload, s: 'firma-forjada' })}`));
    await loadSdk(page);
    await page.waitForFunction(() => true, null, { timeout: 5_000 });
    await page.click('#go').catch(() => {});
    await page.waitForTimeout(400);

    const host = await page.evaluate(() => !!document.getElementById('tracker-qa-panel-host'));
    const names = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'ecommerce.track').map((entry: any) => entry.event_name)
    );
    expect(host).toBe(false);
    expect(names).toEqual([]);
    expect(warnings.some((w) => w.includes('rechazado'))).toBe(true);
    await context.close();
  }, 120_000);

  it('pick: el resultado va a NUESTRO origen y nunca al submitUrl que traiga el link', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await serve(page);

    const alNuestro: string[] = [];
    const alAtacante: string[] = [];
    await page.route(
      (url) => url.pathname.startsWith('/api/element-picks/'),
      (route) => {
        alNuestro.push(route.request().url());
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ recorded: true }) });
      }
    );
    await page.route(
      (url) => url.hostname === 'servidor-del-atacante.example',
      (route) => {
        alAtacante.push(route.request().url());
        return route.fulfill({ contentType: 'application/json', body: '{}' });
      }
    );

    // El link viene firmado por el backend (mismo sobre `{p, s}` que el de QA).
    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) })
    );

    const payload = {
      id: 'pick-1',
      triggerType: 'click',
      purpose: 'validate',
      draftEventConfig: { id: 'click_hero', name: 'Click Hero', eventType: 'custom', trigger: 'click', selector: '#go', parameters: [] },
      // Así se veía el vector: el link traía el destino del POST y el panel le
      // creía. Ahora se ignora y el módulo arma la URL contra el backend.
      submitUrl: 'https://servidor-del-atacante.example/robar',
      exp: Date.now() + 60_000,
    };
    await page.goto(pageUrl(`?tracker_pick=${b64({ p: payload, s: 'firma-valida' })}`));
    await loadSdk(page);
    await page.waitForSelector('#tracker-pick-panel-host');

    // El draft config se registró: el click dispara el evento que el picker espera.
    await page.click('#go');
    await page.waitForSelector('#tracker-pick-panel-host #pick-confirm', { timeout: 10_000 });
    await page.click('#tracker-pick-panel-host #pick-confirm');
    await page.waitForTimeout(600);

    expect(alNuestro).toHaveLength(1);
    expect(alNuestro[0]).toContain('/api/element-picks/pick-1');
    expect(alAtacante).toEqual([]);
    await context.close();
  }, 120_000);

  it('el panel escapa el contenido capturado del sitio (no puede inyectar markup en nuestra UI)', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await serve(page);
    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) })
    );

    const payload = {
      id: 'pick-escape',
      triggerType: 'storage-change',
      purpose: 'discover',
      draftEventConfig: null,
      exp: Date.now() + 60_000,
    };
    await page.goto(pageUrl(`?tracker_pick=${b64({ p: payload, s: 'firma-valida' })}`));
    await loadSdk(page);
    await page.waitForSelector('#tracker-pick-panel-host');

    // El sitio escribe una clave con markup: antes se interpolaba cruda en el
    // `innerHTML` del panel, así que el contenido del sitio podía reescribir
    // nuestra UI de confirmación.
    await page.evaluate(() => localStorage.setItem('<img src=x onerror="window.__pwned=1">', 'valor'));
    await page.waitForSelector('#tracker-pick-panel-host #pick-confirm', { timeout: 10_000 });

    const estado = await page.evaluate(() => {
      const shadow = document.getElementById('tracker-pick-panel-host')?.shadowRoot;
      return {
        pwned: (window as any).__pwned,
        imgsEnPanel: shadow ? shadow.querySelectorAll('img').length : -1,
        textoDelChip: shadow?.querySelector('.chip')?.textContent ?? '',
      };
    });

    expect(estado.pwned).toBeUndefined();
    expect(estado.imgsEnPanel).toBe(0);
    // El texto se muestra escapado (se lee como texto, no como elemento).
    expect(estado.textoDelChip).toContain('<img');
    await context.close();
  }, 120_000);

  it('pick: un link SIN firma se ignora y avisa por consola (no registra el draftEventConfig)', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const warnings: string[] = [];
    page.on('console', (m: ConsoleMessage) => {
      if (m.type() === 'warning') warnings.push(m.text());
    });
    await serve(page);

    let verificaciones = 0;
    await page.route(
      (url) => url.pathname === '/api/qa-links/verify',
      (route) => {
        verificaciones++;
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ valid: true }) });
      }
    );

    // Formato viejo: el payload crudo, sin sobre firmado.
    const payload = {
      id: 'pick-sin-firma',
      triggerType: 'click',
      purpose: 'validate',
      draftEventConfig: { id: 'evt-falso', name: 'Compra Fabricada', eventType: 'ecommerce', trigger: 'click', selector: '#go' },
    };
    await page.goto(pageUrl(`?tracker_pick=${b64(payload)}`));
    await loadSdk(page);
    await page.waitForTimeout(400);
    await page.click('#go').catch(() => {});

    const panel = await page.evaluate(() => !!document.getElementById('tracker-pick-panel-host'));
    const names = await page.evaluate(() =>
      (window as any).dataLayer.filter((entry: any) => entry.event === 'ecommerce.track').map((entry: any) => entry.event_name)
    );
    expect(panel).toBe(false);
    expect(names).toEqual([]);
    expect(verificaciones).toBe(0);
    expect(warnings.some((w) => w.includes('sin firma'))).toBe(true);
    await context.close();
  }, 120_000);
});
