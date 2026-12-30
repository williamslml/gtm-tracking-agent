/**
 * Orquestación del QA de navegador.
 * `launchBrowser` se inyecta (mismo patrón que GtmClient recibiendo el
 * `tagmanager_v2.Tagmanager` por constructor) para no depender de un
 * Chromium real en los tests unitarios: eso lo cubren los archivos `*.chromium.test.ts`.
 */
import { classifyFailure } from '../src/qa/failure-classifier.js';
import { redirectWatch, routeServing } from './helpers/browser.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/browser/datalayer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/datalayer.js')>()),
  waitForDataLayerEvent: vi.fn().mockResolvedValue(undefined),
  readDataLayer: vi.fn().mockResolvedValue([{ event: 'generate_lead' }]),
}));
// Quién envió el evento se comprueba con un navegador real (browser.qa-attribution.chromium.test.ts).
vi.mock('../src/browser/attribution.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/attribution.js')>()),
  attributionProblem: vi.fn().mockResolvedValue(null),
}));
// Sin DNS real: la guarda SSRF tiene sus propias pruebas.
vi.mock('../src/lib/ssrf-guard.js', () => ({ assertPublicHttpUrl: vi.fn().mockResolvedValue(undefined) }));

import { readDataLayer, waitForDataLayerEvent } from '../src/browser/datalayer.js';
import {
  closeAllQaSessions,
  findElement,
  getSessionDataLayer,
  getSessionDiscoveryScreenshot,
  getSessionNetworkCalls,
  resetSessionsForTests,
  runLiveCheck,
  runPairedQaSuite,
  runQaSuite,
  takeSessionScreenshot,
} from '../src/browser/runner.js';
import { sessions } from '../src/browser/sessions.js';
import { COLLECT_ELEMENTS } from '../src/browser/element-collector.js';
import type { CollectedElement, ElementDescription } from '../src/browser/types.js';

function fakePage() {
  const requestHandlers: Array<(req: { url: () => string; method: () => string }) => void> = [];
  return {
    on: vi.fn((event: string, cb: (req: { url: () => string; method: () => string }) => void) => {
      if (event === 'request') requestHandlers.push(cb);
    }),
    goto: vi.fn().mockResolvedValue(undefined),
    // Lectura de los hooks de JS de la página al cerrar el item (ver finalize en
    // runner.ts y tracking/js-hooks.ts): sin hooks capturados devuelve lista vacía.
    evaluate: vi.fn().mockResolvedValue([]),
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
    // Usado por la espera de registro del SDK previa a interactuar (ver
    // waitForTrackerRegistration en runner.ts).
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(undefined),
    viewportSize: vi.fn().mockReturnValue({ width: 1280, height: 720 }),
    // Default sin boundingBox: captureDiscoveryScreenshot lo trata como "no
    // hay nada que capturar" y devuelve undefined — la foto de evidencia
    // queda simplemente ausente, nunca rompe findElement. Los tests que la
    // necesitan sobreescriben page.locator con un mock real.
    locator: vi.fn().mockReturnValue({ boundingBox: vi.fn().mockResolvedValue(null) }),
    addStyleTag: vi.fn().mockResolvedValue(undefined),
    emitRequest: (url: string, method = 'GET') =>
      requestHandlers.forEach((cb) => cb({ url: () => url, method: () => method })),
  };
}

/** Hace que la página devuelva estos elementos a las dos lecturas de `findElement` (ver element-collector.ts). */
function withElements(
  page: ReturnType<typeof fakePage>,
  elements: Array<Partial<CollectedElement> & { selector?: string; section?: ElementDescription['section'] }>
) {
  const collected = elements.map(({ selector: _selector, section: _section, ...element }, index) => ({
    index,
    kind: 'button',
    tagName: 'button',
    visibleText: '',
    hints: '',
    boundingBox: { x: 10, y: 10, width: 50, height: 20 },
    landmark: null,
    components: [],
    isInsideSharedHost: false,
    ...element,
  }));
  page.evaluate = vi.fn(async (source: unknown) => {
    if (source === COLLECT_ELEMENTS)
      return { elements: collected, viewport: { width: 1280, height: 720, pageHeight: 720 }, notice: '' };
    const indexes = /\((\[[\d,]*\])\); \}\)\(\)$/.exec(String(source))?.[1];
    return indexes
      ? (JSON.parse(indexes) as number[]).map((index) => ({
          selector: elements[index]!.selector ?? '#candidate',
          section: elements[index]!.section ?? null,
        }))
      : undefined;
  }) as unknown as typeof page.evaluate;
}

function fakeLauncher(page: ReturnType<typeof fakePage>, containers = ['GTM-EMITTER', 'GTM-RECEIVER']) {
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
    ...redirectWatch(),
    addInitScript: vi.fn().mockResolvedValue(undefined),
    exposeBinding: vi.fn(),
    route: vi.fn(routeServing(...containers)),
  };
  const browser = { newContext: vi.fn().mockResolvedValue(context), close: vi.fn().mockResolvedValue(undefined) };
  return { launcher: vi.fn().mockResolvedValue(browser), context, browser };
}

afterEach(() => {
  resetSessionsForTests();
  vi.clearAllMocks();
  // El default del mock de dataLayer (el test de validatePayload lo sobreescribe).
  vi.mocked(readDataLayer).mockResolvedValue([{ event: 'generate_lead' }]);
});

describe('runQaSuite', () => {
  it('sin evento propio, expectHits cuenta los envíos a la plataforma', async () => {
    const run = async (times: number) => {
      const page = fakePage();
      page.click = vi.fn(async () => {
        for (let i = 0; i < times; i += 1)
          page.emitRequest(
            `https://www.google-analytics.com/g/collect?v=2&tid=G-ABC1234567&cid=1.2&en=cta_click&_s=${i}`
          );
      }) as unknown as typeof page.click;
      const item = {
        itemId: 'x',
        interactions: [{ type: 'click' as const, selector: '#a' }],
        expectedEvent: '',
        taggingStyle: 'native' as const,
        platformExpectations: [{ platform: 'ga4' as const, event: 'cta_click' }],
        expectHits: 1,
      };
      const [result] = await runQaSuite(
        { baseUrl: 'https://ejemplo.com', authorizationCode: 'a', environmentId: '1', items: [item] },
        fakeLauncher(page).launcher
      );
      return result!;
    };
    expect(await run(1)).toMatchObject({ passed: true, hitCount: 1 });
    expect(await run(2)).toMatchObject({
      passed: false,
      hitCount: 2,
      error: expect.stringContaining('se esperaban 1 envío'),
    });
  });

  it('no aprueba si el sitio carga GTM desde otra dirección: habría corrido lo publicado', async () => {
    const { launcher } = fakeLauncher(fakePage(), []);
    const config = {
      baseUrl: 'https://ejemplo.com',
      authorizationCode: 'a',
      environmentId: '1',
      items: [{ itemId: 'x', interactions: [], expectedEvent: 'generate_lead' }],
    };
    const [result] = await runQaSuite(config, launcher);
    expect(result).toMatchObject({ passed: false, error: expect.stringContaining('no se probó la versión nueva') });
    expect(classifyFailure(result!, 1)).toMatchObject({ action: 'in_review', category: 'preview_not_served' });

    const other = fakeLauncher(fakePage(), ['GTM-OTRO']);
    const [wrong] = await runQaSuite(
      { ...config, containerConfigs: { 'GTM-PROPIO': { authorizationCode: 'a', environmentId: '1' } } },
      other.launcher
    );
    expect(wrong).toMatchObject({ passed: false, error: expect.stringContaining('GTM-PROPIO') });
  });

  it('con evento en el dataLayer y sin el envío pedido, no pasa; tampoco si los fragmentos viajan en envíos distintos', async () => {
    vi.stubEnv('QA_NETWORK_MATCH_TIMEOUT_MS', '150');
    vi.stubEnv('QA_TRACKING_GRACE_MS', '0');
    const run = async (requests: string[]) => {
      const page = fakePage();
      page.click = vi.fn(async () => requests.forEach((url) => page.emitRequest(url))) as unknown as typeof page.click;
      const item = {
        itemId: 'a',
        interactions: [{ type: 'click' as const, selector: '#cta' }],
        expectedEvent: 'generate_lead',
        networkMatchAll: ['en=compra', 'ep.valor=99'],
      };
      const [result] = await runQaSuite(
        { baseUrl: 'https://ejemplo.com', authorizationCode: 'a', environmentId: 'e', items: [item] },
        fakeLauncher(page).launcher
      );
      return result!.passed;
    };
    const hit = 'https://www.google-analytics.com/g/collect?v=2&';
    expect(await run([])).toBe(false);
    expect(await run([`${hit}en=compra`, `${hit}en=page_view&ep.valor=99`])).toBe(false);
    expect(await run([`${hit}en=compra&ep.valor=99`])).toBe(true);
    vi.unstubAllEnvs();
  });

  it('modo smoke con networkMatchAll: exige TODOS los fragmentos y tolera la codificación del cuerpo', async () => {
    // Sirve para probar que un tag de plataforma disparó CON su evento y sus
    // parámetros, no solo que hubo un request al dominio (eso lo satisfaría la
    // base). GA4 los manda en el cuerpo del POST con `%20`, así que un spec
    // escrito con el valor "humano" tiene que matchear igual.
    const page = fakePage();
    const { launcher } = fakeLauncher(page);
    page.click = vi.fn(async () => {
      page.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click&ep.section=home');
    }) as unknown as typeof page.click;
    const item = {
      itemId: 'ga4-and',
      interactions: [{ type: 'click' as const, selector: '#cta' }],
      expectedEvent: '',
      networkMatchAll: ['en=button_click', 'ep.section=home'],
    };

    const ok = await runQaSuite(
      { baseUrl: 'https://ejemplo.com', authorizationCode: 'a', environmentId: 'e', items: [item] },
      launcher
    );
    expect(ok[0].passed).toBe(true);

    // Un fragmento que no está en el request => el item queda fallado (nunca un
    // falso positivo). Ojo: el runner no tira - devuelve el resultado con error.
    const page2 = fakePage();
    const { launcher: launcher2 } = fakeLauncher(page2);
    page2.click = vi.fn(async () => {
      page2.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click&ep.section=OTRA');
    }) as unknown as typeof page2.click;
    const fallado = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [{ ...item, itemId: 'ga4-and-falla' }],
      },
      launcher2
    );
    expect(fallado[0].passed).toBe(false);
    expect(fallado[0].error).toMatch(/no disparó/i);
  });

  it('expectHits: cuenta los hits y falla si llegan de más o de menos (duplicados)', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);
    // Dos requests, un hit cada uno (el caso de un tag que dispara dos veces).
    // El agrupado de GA4 (varios hits en un mismo POST, separados por \r\n en el
    // cuerpo) se verifica contra el sitio real — el cuerpo solo lo ve el CDP,
    // que un contexto falso no tiene.
    page.click = vi.fn(async () => {
      page.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click');
      page.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click');
    }) as unknown as typeof page.click;

    const dos = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [
          {
            itemId: 'dup',
            interactions: [{ type: 'click', selector: '#cta' }],
            expectedEvent: '',
            networkMatch: ['en=button_click'],
            expectHits: 2,
          },
        ],
      },
      launcher
    );
    expect(dos[0].passed).toBe(true);
    expect(dos[0].hitCount).toBe(2);
    expect(dos[0].matchedNetworkFragments).toEqual(['en=button_click']);

    const page2 = fakePage();
    const { launcher: launcher2 } = fakeLauncher(page2);
    page2.click = vi.fn(async () => {
      page2.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click');
      page2.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click');
    }) as unknown as typeof page2.click;
    const unoEsperado = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [
          {
            itemId: 'dup-malo',
            interactions: [{ type: 'click', selector: '#cta' }],
            expectedEvent: '',
            networkMatch: ['en=button_click'],
            expectHits: 1,
          },
        ],
      },
      launcher2
    );
    expect(unoEsperado[0].passed).toBe(false);
    expect(unoEsperado[0].error).toMatch(/Se esperaban 1 envío/);
  });

  it('falla cerrado si el item no tiene nada que validar (sin expectedEvent ni fragmentos de red)', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const r = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [{ itemId: 'vacio', interactions: [], expectedEvent: '' }],
      },
      launcher
    );

    expect(r[0].passed).toBe(false);
    expect(r[0].error).toMatch(/no tiene nada que validar/);
  });

  it('explica un hit abortado en vez de decir "el tag no disparó"', async () => {
    const previo = process.env.QA_NETWORK_MATCH_TIMEOUT_MS;
    process.env.QA_NETWORK_MATCH_TIMEOUT_MS = '300';
    try {
      const page = fakePage();
      const { launcher } = fakeLauncher(page);
      const handlers: Record<string, Array<(arg: unknown) => void>> = {};
      page.on = vi.fn((event: string, cb: (arg: unknown) => void) => {
        (handlers[event] ??= []).push(cb);
      }) as unknown as typeof page.on;
      // El item se valida por `en=` (que viaja en el CUERPO del POST, no en la
      // URL): si la request queda abortada, el cuerpo no se puede leer y el
      // evento no aparece. El mensaje tiene que decir eso, no que el tag no
      // disparó.
      page.click = vi.fn(async () => {
        handlers.requestfailed?.forEach((cb) =>
          cb({
            method: () => 'POST',
            url: () => 'https://www.google-analytics.com/g/collect?v=2&tid=G-TEST',
            failure: () => ({ errorText: 'net::ERR_ABORTED' }),
          })
        );
      }) as unknown as typeof page.click;

      const r = await runQaSuite(
        {
          baseUrl: 'https://ejemplo.com',
          authorizationCode: 'a',
          environmentId: 'e',
          items: [
            {
              itemId: 'abortado',
              interactions: [{ type: 'click', selector: '#cta' }],
              expectedEvent: '',
              networkMatchAll: ['en=button_click'],
            },
          ],
        },
        launcher
      );

      expect(r[0].passed).toBe(false);
      expect(r[0].error).toMatch(/se cortaron antes de terminar/);
      expect(r[0].error).toMatch(/no significa que el tag no se haya disparado/);
      expect(r[0].error).toMatch(/google-analytics\.com/);
    } finally {
      if (previo === undefined) delete process.env.QA_NETWORK_MATCH_TIMEOUT_MS;
      else process.env.QA_NETWORK_MATCH_TIMEOUT_MS = previo;
    }
  });

  it('captura errores de JS y requests fallidos y los usa para explicar un fallo', async () => {
    const previo = process.env.QA_NETWORK_MATCH_TIMEOUT_MS;
    process.env.QA_NETWORK_MATCH_TIMEOUT_MS = '300'; // no esperar 10s en el test
    try {
      const page = fakePage();
      const { launcher } = fakeLauncher(page);
      const handlers: Record<string, Array<(arg: unknown) => void>> = {};
      page.on = vi.fn((event: string, cb: (arg: unknown) => void) => {
        (handlers[event] ??= []).push(cb);
      }) as unknown as typeof page.on;
      // Durante la corrida (el click): la página tira un TypeError y el request a
      // la plataforma se corta. No hay hit → falla, y el motivo tiene que
      // decir las dos cosas en vez de un timeout genérico.
      page.click = vi.fn(async () => {
        handlers.pageerror?.forEach((cb) => cb(new Error('TypeError: tracker is undefined')));
        handlers.requestfailed?.forEach((cb) =>
          cb({
            method: () => 'POST',
            url: () => 'https://www.google-analytics.com/g/collect',
            failure: () => ({ errorText: 'net::ERR_CONNECTION_RESET' }),
          })
        );
      }) as unknown as typeof page.click;

      const r = await runQaSuite(
        {
          baseUrl: 'https://ejemplo.com',
          authorizationCode: 'a',
          environmentId: 'e',
          items: [
            {
              itemId: 'roto',
              interactions: [{ type: 'click', selector: '#cta' }],
              expectedEvent: '',
              networkMatch: ['google-analytics.com'],
            },
          ],
        },
        launcher
      );

      expect(r[0].passed).toBe(false);
      expect(r[0].error).toMatch(/envío a la plataforma falló/);
      expect(r[0].error).toMatch(/TypeError: tracker is undefined/);
      expect(r[0].failedRequests).toHaveLength(1);
      expect(r[0].pageErrors).toHaveLength(1);
    } finally {
      if (previo === undefined) delete process.env.QA_NETWORK_MATCH_TIMEOUT_MS;
      else process.env.QA_NETWORK_MATCH_TIMEOUT_MS = previo;
    }
  });

  it.each([
    ['con evento', { expectedEvent: 'generate_lead' }],
    ['solo por red', { expectedEvent: '', networkMatch: ['google-analytics.com'] }],
  ])('runs: no repite una prueba que hizo un envío real al sitio: %s', async (_name, check) => {
    const page = fakePage();
    const { launcher, context } = fakeLauncher(page);
    page.click = vi.fn(async () => {
      const pass = vi.fn(async () => undefined);
      for (const [matcher, handler] of context.route.mock.calls as unknown as Array<
        [unknown, (route: unknown) => Promise<void>]
      >)
        if (matcher === '**/*')
          await handler({
            request: () => ({
              url: () => 'https://ejemplo.com/api/pedido',
              method: () => 'POST',
              resourceType: () => 'fetch',
              isNavigationRequest: () => false,
              postData: () => null,
            }),
            fallback: pass,
          });
      page.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=lead');
    }) as unknown as typeof page.click;
    const [result] = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: '1',
        items: [
          {
            itemId: 'x',
            interactions: [{ type: 'click', selector: '#pagar' }],
            ...check,
            taggingStyle: 'native',
            runs: 3,
          },
        ],
      },
      launcher
    );
    expect(launcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ passed: true, sentToSite: true, stoppedAfterSending: true });
  });

  it('runs: corre el item N veces y falla si el resultado no se repite (intermitencia)', async () => {
    const resultados = [true, false];
    let corrida = 0;
    const launcher = vi.fn(async () => {
      const page = fakePage();
      const contexto = {
        newPage: vi.fn().mockResolvedValue(page),
        ...redirectWatch(),
        addInitScript: vi.fn().mockResolvedValue(undefined),
        exposeBinding: vi.fn(),
        route: vi.fn(routeServing('GTM-PRUEBA')),
      };
      const browser = { newContext: vi.fn().mockResolvedValue(contexto), close: vi.fn().mockResolvedValue(undefined) };
      const ok = resultados[corrida++];
      page.click = vi.fn(async () => {
        if (ok) page.emitRequest('https://www.google-analytics.com/g/collect?v=2&en=button_click');
      }) as unknown as typeof page.click;
      return browser;
    });

    const r = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [
          {
            itemId: 'intermitente',
            interactions: [{ type: 'click', selector: '#cta' }],
            expectedEvent: '',
            networkMatch: ['en=button_click'],
            runs: 2,
          },
        ],
      },
      launcher as never
    );

    expect(r).toHaveLength(1);
    expect(r[0].passed).toBe(false);
    expect(r[0].error).toMatch(/no dio siempre lo mismo: pasó 1 de 2/);
  });

  it('deja abierta solo la última corrida de cada item, y ninguna al validar lo publicado', async () => {
    const item = { itemId: 'x', interactions: [], expectedEvent: 'generate_lead', runs: 3 };
    const closes: Array<ReturnType<typeof vi.fn>> = [];
    const launcher = async () => {
      const { browser } = fakeLauncher(fakePage());
      closes.push(browser.close);
      return browser as never;
    };
    await runQaSuite(
      { baseUrl: 'https://ejemplo.com', authorizationCode: 'a', environmentId: 'e', items: [item] },
      launcher
    );
    expect(closes.map((close) => close.mock.calls.length)).toEqual([1, 1, 0]);

    closes.length = 0;
    await runLiveCheck({ baseUrl: 'https://ejemplo.com', item }, launcher);
    expect(closes.map((close) => close.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it('una búsqueda terminada se puede cerrar por tiempo', async () => {
    const page = fakePage();
    withElements(page, [{ visibleText: 'Cotizar' }]);
    const { sessionId } = await findElement('https://ejemplo.com', 'cotizar', 'single', fakeLauncher(page).launcher);
    expect(sessions.get(sessionId)?.inUse).toBe(false);
  });

  it('validatePayload: falla si falta un parámetro declarado y avisa por claves extra', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);
    vi.mocked(readDataLayer).mockResolvedValue([
      { event: 'custom.track', event_name: 'button_click', event_data: { section: 'home', otro: 'x' } },
    ]);

    const r = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [
          {
            itemId: 'payload',
            interactions: [],
            expectedEvent: 'button_click',
            eventConfig: {
              name: 'button_click',
              eventType: 'custom',
              parameters: [
                { name: 'section', paramType: 'event_data' },
                // Sin tipo, el SDK lo envía en event_data.
                { key: 'sub_section' },
              ],
            },
            validatePayload: true,
          },
        ],
      },
      launcher
    );

    expect(r[0].passed).toBe(false);
    expect(r[0].error).toMatch(/sin valor en estos parámetros: sub_section/);

    vi.mocked(readDataLayer).mockResolvedValue([
      {
        event: 'custom.track',
        event_name: 'button_click',
        event_data: { section: 'home', sub_section: 'hero', otro: 'x' },
      },
    ]);
    const ok = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'a',
        environmentId: 'e',
        items: [
          {
            itemId: 'payload-ok',
            interactions: [],
            expectedEvent: 'button_click',
            eventConfig: {
              name: 'button_click',
              eventType: 'custom',
              parameters: [
                { name: 'section', paramType: 'event_data' },
                { name: 'sub_section', paramType: 'event_data' },
              ],
            },
            validatePayload: true,
          },
        ],
      },
      launcher
    );
    expect(ok[0].passed).toBe(true);
    expect(ok[0].payloadWarnings).toEqual(['otro']);
    vi.mocked(readDataLayer).mockResolvedValue([{ event: 'generate_lead' }]);
  });

  it('modo smoke por red: corre las interacciones antes de esperar el request (tag de EVENTO validado por red)', async () => {
    // Regresión: el modo smoke solo hacía `goto` y esperaba el
    // request, sin correr las interacciones — un tag de evento (GA4) disparado
    // por un click del SDK nunca se lanzaba y el QA decía "el tag base no
    // disparó" con el tag perfectamente bien.
    const page = fakePage();
    const { launcher } = fakeLauncher(page);
    page.click = vi.fn(async () => {
      page.emitRequest('https://www.google-analytics.com/g/collect?v=2&tid=G-XXXXXXXXXX');
    }) as unknown as typeof page.click;

    const results = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [
          {
            itemId: 'ga4-evento',
            interactions: [{ type: 'click', selector: '#cta' }],
            expectedEvent: '',
            networkMatch: ['google-analytics.com'],
          },
        ],
      },
      launcher
    );

    expect(page.click).toHaveBeenCalledWith('#cta');
    expect(results[0].passed).toBe(true);
  });

  it('reproduce las interacciones en orden y marca el item como aprobado si llega el evento', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const results = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [
          {
            itemId: 'item-1',
            interactions: [{ type: 'click', selector: '#btn-demo' }],
            expectedEvent: 'generate_lead',
          },
        ],
      },
      launcher
    );

    expect(page.goto).toHaveBeenCalledWith('https://ejemplo.com/');
    expect(page.click).toHaveBeenCalledWith('#btn-demo');
    expect(waitForDataLayerEvent).toHaveBeenCalledWith(page, 'generate_lead', expect.any(Number));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ itemId: 'item-1', passed: true, expectedEvent: 'generate_lead' });
    expect(results[0].sessionId).toBeTruthy();
  });

  it('con eventConfig, espera a que el tag quede registrado en el SDK ANTES de interactuar (el <script src> del SDK es asíncrono, un click anterior al registro se pierde)', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [
          {
            itemId: 'item-sdk',
            interactions: [{ type: 'click', selector: '#btn-demo' }],
            expectedEvent: 'button_click - Hero Comenzar a estudiar',
            eventConfig: {
              id: 'button_click_hero_comenzar_estudiar',
              name: 'button_click - Hero Comenzar a estudiar',
              eventType: 'custom',
            },
          },
        ],
      },
      launcher
    );

    const [predicate, key] = page.waitForFunction.mock.calls[0];
    // La clave es el `id` del eventConfig, no el snake_case del `name`: el SDK
    // registra con `this._events[config.id]` (sdk/tracking-sdk.js) — el
    // snake_case del name es solo el `event_name` que se empuja al dataLayer.
    expect(key).toBe('button_click_hero_comenzar_estudiar');
    expect(predicate).toBeTypeOf('function');
    expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeLessThan(page.click.mock.invocationCallOrder[0]);
  });

  it('evento nativo: se valida por el hit de la plataforma con su evento y parámetros, sin esperar al SDK', async () => {
    const nativeItem = (itemId: string) => ({
      itemId,
      taggingStyle: 'native' as const,
      interactions: [{ type: 'click' as const, selector: '#cta-comprar' }],
      expectedEvent: '',
      // Aunque llegara un eventConfig, un evento nativo nunca espera el motor del SDK.
      eventConfig: { id: 'no-aplica', name: 'no aplica', eventType: 'custom' },
      platformExpectations: [{ platform: 'ga4', event: 'cta_click', params: { section: 'home' } }],
    });
    const run = async (hitUrl: string, itemId: string) => {
      const page = fakePage();
      const { launcher } = fakeLauncher(page);
      page.click = vi.fn(async () => {
        page.emitRequest(hitUrl);
      }) as unknown as typeof page.click;
      const [result] = await runQaSuite(
        { baseUrl: 'https://ejemplo.com', authorizationCode: 'a', environmentId: 'e', items: [nativeItem(itemId)] },
        launcher
      );
      return { result, page };
    };

    const ok = await run(
      'https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=cta_click&ep.section=home',
      'nativo-ok'
    );
    expect(ok.result.passed).toBe(true);
    expect(ok.page.waitForFunction).not.toHaveBeenCalled();
    expect(waitForDataLayerEvent).not.toHaveBeenCalled();

    const otroEvento = await run(
      'https://www.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view',
      'nativo-falla'
    );
    expect(otroEvento.result.passed).toBe(false);
    expect(otroEvento.result.error).toMatch(/Contrato por plataforma/);
  });

  it('sin eventConfig (tag que no pasa por el SDK, ej. GA4) no espera ningún registro', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [
          { itemId: 'item-ga4', interactions: [{ type: 'click', selector: '#btn-demo' }], expectedEvent: 'purchase' },
        ],
      },
      launcher
    );

    expect(page.waitForFunction).not.toHaveBeenCalled();
  });

  it('re-espera el registro después de cada recarga: el tag vuelve a dispararse en la página nueva', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [
          {
            itemId: 'item-reload',
            interactions: [
              { type: 'goto', url: 'https://ejemplo.com/paso-2' },
              { type: 'click', selector: '#btn-final' },
            ],
            expectedEvent: 'button_click - Hero Comenzar a estudiar',
            eventConfig: {
              id: 'button_click_hero_comenzar_estudiar',
              name: 'button_click - Hero Comenzar a estudiar',
              eventType: 'custom',
            },
          },
        ],
      },
      launcher
    );

    expect(page.waitForFunction).toHaveBeenCalledTimes(1);
    expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeGreaterThan(page.goto.mock.invocationCallOrder[1]);
    expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeLessThan(page.click.mock.invocationCallOrder[0]);
  });

  it('marca el item como fallido si waitForDataLayerEvent rechaza, sin tirar abajo el lote', async () => {
    vi.mocked(waitForDataLayerEvent).mockRejectedValueOnce(new Error('timeout esperando el evento'));
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const results = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [{ itemId: 'item-fallido', interactions: [], expectedEvent: 'purchase' }],
      },
      launcher
    );

    expect(results[0]).toMatchObject({ itemId: 'item-fallido', passed: false, error: 'timeout esperando el evento' });
  });

  it('permite consultar dataLayer y network calls de una sesión después del run', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const [result] = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [{ itemId: 'item-1', interactions: [], expectedEvent: 'generate_lead' }],
      },
      launcher
    );

    page.emitRequest('https://www.googletagmanager.com/gtm.js?id=GTM-XXXX');
    page.emitRequest('https://analytics.example.com/collect');

    const dataLayer = await getSessionDataLayer(result.sessionId);
    expect(dataLayer).toEqual([{ event: 'generate_lead' }]);

    const gtmCalls = getSessionNetworkCalls(result.sessionId, 'googletagmanager');
    expect(gtmCalls).toHaveLength(1);
    expect(getSessionNetworkCalls(result.sessionId, '')).toHaveLength(2);

    const screenshot = await takeSessionScreenshot(result.sessionId);
    expect(page.screenshot).toHaveBeenCalledWith({ path: screenshot.path });
    expect(screenshot.path).toContain(result.sessionId);
  });

  it('lanza AppError si se consulta una sessionId inexistente', async () => {
    await expect(getSessionDataLayer('no-existe')).rejects.toThrow(/ya se cerró. Vuelve a correrla/);
  });

  it('limpia sesiones vencidas de forma activa vía un intervalo, sin depender de una corrida nueva (fuga de Chromium cerrada en auditoría)', async () => {
    vi.useFakeTimers();
    try {
      const page = fakePage();
      const { launcher, browser } = fakeLauncher(page);

      await runQaSuite(
        {
          baseUrl: 'https://ejemplo.com',
          authorizationCode: 'auth-1',
          environmentId: 'env-1',
          items: [{ itemId: 'item-1', interactions: [], expectedEvent: 'generate_lead' }],
        },
        launcher
      );

      expect(browser.close).not.toHaveBeenCalled();
      // TTL de sesión (10 min) + al menos un ciclo del intervalo de limpieza
      // (5 min) — sin ninguna corrida nueva de QA en el medio.
      await vi.advanceTimersByTimeAsync(16 * 60 * 1000);

      expect(browser.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runPairedQaSuite (QA cruzado entre 2 contenedores)', () => {
  it('corre emisor y receptor en UNA sola sesión/página compartida y devuelve 2 resultados con el mismo sessionId', async () => {
    const page = fakePage();
    const { launcher, context } = fakeLauncher(page);

    const [emitterResult, receiverResult] = await runPairedQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        containerConfigs: {
          'GTM-EMITTER': { authorizationCode: 'auth-emitter', environmentId: 'env-emitter' },
          'GTM-RECEIVER': { authorizationCode: 'auth-receiver', environmentId: 'env-receiver' },
        },
        emitter: {
          itemId: 'item-emisor',
          interactions: [{ type: 'click', selector: '#btn-demo' }],
          expectedEvent: 'generate_lead',
        },
        receiver: { itemId: 'item-receptor', interactions: [], expectedEvent: 'generate_lead' },
      },
      launcher
    );

    // Una sola sesión de navegador para los 2 items: un solo newContext/newPage/goto.
    expect(launcher).toHaveBeenCalledTimes(1);
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(page.click).toHaveBeenCalledWith('#btn-demo');

    // El evento esperado se chequea sobre EL MISMO page, una vez por item.
    expect(waitForDataLayerEvent).toHaveBeenCalledTimes(2);
    expect(waitForDataLayerEvent).toHaveBeenNthCalledWith(1, page, 'generate_lead', expect.any(Number));
    expect(waitForDataLayerEvent).toHaveBeenNthCalledWith(2, page, 'generate_lead', expect.any(Number));

    expect(emitterResult).toMatchObject({ itemId: 'item-emisor', passed: true, expectedEvent: 'generate_lead' });
    expect(receiverResult).toMatchObject({ itemId: 'item-receptor', passed: true, expectedEvent: 'generate_lead' });
    expect(emitterResult.sessionId).toBe(receiverResult.sessionId);
  });

  it('cuenta los eventos de cada lado cuando la prueba declara cuántos espera', async () => {
    const { launcher } = fakeLauncher(fakePage());
    vi.mocked(readDataLayer).mockResolvedValue([{ event: 'generate_lead' }, { event: 'generate_lead' }]);
    const side = { interactions: [], expectedEvent: 'generate_lead' };
    const [emitter, receiver] = await runPairedQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        containerConfigs: {},
        emitter: { ...side, itemId: 'a', expectHits: 2 },
        receiver: { ...side, itemId: 'b', expectHits: 1 },
      },
      launcher
    );
    expect(emitter.passed).toBe(true);
    expect(receiver).toMatchObject({ passed: false, error: expect.stringContaining('se esperaban 1') });
  });

  it('si el emisor nunca dispara su evento, marca los 2 lados como fallidos sin intentar esperar el del receptor', async () => {
    vi.mocked(waitForDataLayerEvent).mockRejectedValueOnce(new Error('timeout esperando el evento del emisor'));
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const [emitterResult, receiverResult] = await runPairedQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        containerConfigs: {
          'GTM-EMITTER': { authorizationCode: 'auth-emitter', environmentId: 'env-emitter' },
          'GTM-RECEIVER': { authorizationCode: 'auth-receiver', environmentId: 'env-receiver' },
        },
        emitter: { itemId: 'item-emisor', interactions: [], expectedEvent: 'generate_lead' },
        receiver: { itemId: 'item-receptor', interactions: [], expectedEvent: 'generate_lead' },
      },
      launcher
    );

    expect(waitForDataLayerEvent).toHaveBeenCalledTimes(1);
    expect(emitterResult).toMatchObject({
      itemId: 'item-emisor',
      passed: false,
      error: 'timeout esperando el evento del emisor',
    });
    expect(receiverResult).toMatchObject({ itemId: 'item-receptor', passed: false });
    expect(emitterResult.sessionId).toBe(receiverResult.sessionId);
  });

  it('los errores de la página explican el fallo de los dos lados, igual que en la prueba de un solo elemento', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);
    page.click = vi.fn(async () => {
      for (const [event, listener] of page.on.mock.calls as unknown as Array<[string, (value: unknown) => void]>)
        if (event === 'pageerror') listener(new Error('tracker is undefined'));
    }) as unknown as typeof page.click;
    vi.mocked(waitForDataLayerEvent).mockRejectedValueOnce(new Error('timeout esperando el evento'));
    const [emitter, receiver] = await runPairedQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        containerConfigs: {},
        emitter: { itemId: 'a', interactions: [{ type: 'click', selector: '#cta' }], expectedEvent: 'generate_lead' },
        receiver: { itemId: 'b', interactions: [], expectedEvent: 'generate_lead' },
      },
      launcher
    );
    expect(emitter.error).toMatch(/^timeout esperando el evento Además: .*tracker is undefined/);
    expect(emitter.pageErrors).toEqual(['tracker is undefined']);
    expect(receiver.pageErrors).toEqual(['tracker is undefined']);
  });

  it('si solo falla el lado receptor, el emisor queda aprobado y el receptor fallido, sobre la misma sesión', async () => {
    vi.mocked(waitForDataLayerEvent)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('el receptor nunca reaccionó'));
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const [emitterResult, receiverResult] = await runPairedQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        containerConfigs: {
          'GTM-EMITTER': { authorizationCode: 'auth-emitter', environmentId: 'env-emitter' },
          'GTM-RECEIVER': { authorizationCode: 'auth-receiver', environmentId: 'env-receiver' },
        },
        emitter: { itemId: 'item-emisor', interactions: [], expectedEvent: 'generate_lead' },
        receiver: { itemId: 'item-receptor', interactions: [], expectedEvent: 'generate_lead' },
      },
      launcher
    );

    expect(emitterResult).toMatchObject({ itemId: 'item-emisor', passed: true });
    expect(receiverResult).toMatchObject({
      itemId: 'item-receptor',
      passed: false,
      error: 'el receptor nunca reaccionó',
    });
    expect(emitterResult.sessionId).toBe(receiverResult.sessionId);
  });
});

describe('findElement ("trackea el botón de Cotizar" sin CSS/ID)', () => {
  it('devuelve el selector y la sección del elemento que coincide', async () => {
    const page = fakePage();
    const section = { selector: '.hero', description: 'section.hero → [a.cta "Comenzar a estudiar"]' };
    withElements(page, [
      { visibleText: 'Contacto', kind: 'link', tagName: 'a', selector: '#nav-contacto' },
      { visibleText: 'Cotizar', selector: '#cta-cotizar', section },
    ]);
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher);

    expect(result.exactMatch).toMatchObject({
      selector: '#cta-cotizar',
      visibleText: 'Cotizar',
      tagName: 'button',
      section,
    });
    expect(result.similarMatches).toHaveLength(0);
    expect(result.sessionId).toBeTruthy();
  });

  it('espera a que la página termine de dibujarse y soporta una navegación propia del sitio', async () => {
    const page = fakePage();
    withElements(page, [{ visibleText: 'Cotizar', selector: '#cta' }]);
    const settled = page.evaluate as unknown as (source: unknown) => Promise<unknown>;
    let reads = 0;
    page.evaluate = vi.fn(async (source: unknown) => {
      if (source === COLLECT_ELEMENTS && (reads += 1) === 1)
        return { elements: [], viewport: { width: 1280, height: 720, pageHeight: 720 }, notice: '' };
      if (source === COLLECT_ELEMENTS && reads === 2)
        throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation');
      return settled(source);
    }) as unknown as typeof page.evaluate;
    const result = await findElement(
      'https://ejemplo.com',
      'el botón de Cotizar',
      'single',
      fakeLauncher(page).launcher
    );
    expect(result.exactMatch?.selector).toBe('#cta');
  });

  it('una página de verificación se informa como bloqueo, no como elemento inexistente', async () => {
    const page = fakePage();
    page.evaluate = vi.fn().mockResolvedValue({
      elements: [],
      viewport: { width: 1280, height: 720, pageHeight: 720 },
      notice: 'Un momento… Verificación de seguridad en curso',
    });
    const result = await findElement(
      'https://ejemplo.com',
      'el botón de Cotizar',
      'single',
      fakeLauncher(page).launcher
    );
    expect(result.blocked).toMatchObject({ reason: expect.stringContaining('bloqueo externo') });
  });

  it('un bloqueo externo (CAPTCHA/bot) en page.goto devuelve blocked:true en vez de tirar o devolver candidatos de la página de bloqueo', async () => {
    const page = fakePage();
    page.goto = vi.fn().mockRejectedValue(new Error('page.goto: Timeout 30000ms exceeded'));
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher);

    expect(result.blocked).toMatchObject({ reason: expect.stringContaining('bloqueo externo') });
    expect(result.exactMatch).toBeNull();
    expect(result.similarMatches).toHaveLength(0);
    expect(result.patternMatches).toHaveLength(0);
  });

  it('la sesión sigue registrada aunque el bloqueo frene la búsqueda — browser_screenshot(sessionId) puede mostrarle al humano la página de bloqueo', async () => {
    const page = fakePage();
    page.goto = vi.fn().mockRejectedValue(new Error('Attention Required! | Cloudflare'));
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher);

    await expect(takeSessionScreenshot(result.sessionId)).resolves.toBeDefined();
  });

  it('un error que NO pinta bloqueo externo se sigue propagando tal cual (nunca se lo traga en silencio)', async () => {
    const page = fakePage();
    page.goto = vi.fn().mockRejectedValue(new Error('Target page, context or browser has been closed'));
    const { launcher } = fakeLauncher(page);

    await expect(findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher)).rejects.toThrow(
      'Target page, context or browser has been closed'
    );
  });

  it('deja la sesión registrada — browser_screenshot(sessionId) sirve después para desambiguar', async () => {
    const page = fakePage();
    withElements(page, [{ visibleText: 'Contacto' }]);
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'algo que no existe', 'single', launcher);

    await expect(takeSessionScreenshot(result.sessionId)).resolves.toBeDefined();
  });

  it('un exactMatch dispara una foto de evidencia (outline temporal + screenshot recortado), guardada en la sesión — nunca en QA (ver plan de evidencia visual)', async () => {
    const page = fakePage();
    withElements(page, [{ visibleText: 'Cotizar', selector: '#cta-cotizar' }]);

    const discoveryLocator = {
      scrollIntoViewIfNeeded: vi.fn().mockResolvedValue(undefined),
      boundingBox: vi.fn().mockResolvedValue({ x: 100, y: 100, width: 50, height: 20 }),
      evaluate: vi.fn().mockResolvedValue(undefined),
    };
    (discoveryLocator as unknown as { first: () => typeof discoveryLocator }).first = () => discoveryLocator;
    page.locator = vi.fn().mockReturnValue(discoveryLocator) as unknown as typeof page.locator;
    page.screenshot = vi.fn().mockResolvedValue(Buffer.from('foto-de-evidencia')) as unknown as typeof page.screenshot;
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher);

    expect(result.exactMatch).toMatchObject({ selector: '#cta-cotizar' });
    expect(page.locator).toHaveBeenCalledWith('#cta-cotizar');
    expect(page.screenshot).toHaveBeenCalledWith({ clip: expect.objectContaining({ x: 0, y: 0 }) }); // 100-120 clamp a 0
    expect(getSessionDiscoveryScreenshot(result.sessionId)).toBe(Buffer.from('foto-de-evidencia').toString('base64'));
  });

  it('sin exactMatch (ambiguo o sin resultados), no captura ninguna foto de evidencia', async () => {
    const page = fakePage();
    withElements(page, [{ visibleText: 'Contacto' }]);
    const { launcher } = fakeLauncher(page);

    const result = await findElement('https://ejemplo.com', 'algo que no existe', 'single', launcher);

    expect(result.exactMatch).toBeNull();
    expect(getSessionDiscoveryScreenshot(result.sessionId)).toBeUndefined();
  });

  it('mode pattern devuelve un selector que cubre todas las instancias', async () => {
    const page = fakePage();
    withElements(
      page,
      Array.from({ length: 3 }, () => ({
        visibleText: 'Agregar al carrito',
        components: [{ name: 'product-card', selector: '.product-card button', instances: 3 }],
      }))
    );
    const result = await findElement(
      'https://ejemplo.com',
      'todos los productos',
      'pattern',
      fakeLauncher(page).launcher
    );
    expect(result).toMatchObject({
      exactMatch: null,
      similarMatches: [],
      patternMatches: [{ selector: '.product-card button', instanceCount: 3 }],
    });
  });
});

describe('closeAllQaSessions', () => {
  it('cierra los navegadores de TODAS las sesiones vivas y las da de baja (apagado ordenado del proceso)', async () => {
    // El timer de evicción los limpia recién a los 10 minutos: el apagado tiene que cerrarlos él.
    const pageA = fakePage();
    const { launcher: launcherA, browser: browserA } = fakeLauncher(pageA);
    const [resultA] = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [{ itemId: 'item-a', interactions: [], expectedEvent: 'generate_lead' }],
      },
      launcherA
    );

    const pageB = fakePage();
    const { launcher: launcherB, browser: browserB } = fakeLauncher(pageB);
    const [resultB] = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth-1',
        environmentId: 'env-1',
        items: [{ itemId: 'item-b', interactions: [], expectedEvent: 'generate_lead' }],
      },
      launcherB
    );

    await closeAllQaSessions();

    expect(browserA.close).toHaveBeenCalled();
    expect(browserB.close).toHaveBeenCalled();
    // Sesiones dadas de baja: ya no se puede inspeccionar nada de ellas.
    await expect(getSessionDataLayer(resultA.sessionId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(getSessionDataLayer(resultB.sessionId)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('runLiveCheck (validación en vivo del Catálogo)', () => {
  it('carga el contenedor publicado: no intercepta gtm.js ni usa environment, y cierra el navegador al terminar', async () => {
    const page = fakePage();
    const { launcher, context, browser } = fakeLauncher(page);
    const result = await runLiveCheck(
      {
        baseUrl: 'https://ejemplo.com',
        item: {
          itemId: 'item-live',
          interactions: [{ type: 'click', selector: '#comprar' }],
          expectedEvent: 'generate_lead',
        },
      },
      launcher
    );
    expect(result.passed).toBe(true);
    expect(page.goto).toHaveBeenCalledWith('https://ejemplo.com/');
    expect(page.click).toHaveBeenCalledWith('#comprar');
    // Ninguna ruta sobre gtm.js: sin gtm_auth ni gtm_preview.
    expect(context.route).not.toHaveBeenCalledWith(expect.stringContaining('gtm.js'), expect.anything());
    expect(browser.close).toHaveBeenCalled();
    await expect(getSessionDataLayer(result.sessionId)).rejects.toThrow('ya se cerró');
  });

  it('el elemento que ya no existe se informa como fallo, con el navegador cerrado igual', async () => {
    const page = fakePage();
    page.click = vi
      .fn()
      .mockRejectedValue(
        new Error("page.click: Timeout 5000ms exceeded. waiting for locator('#comprar')")
      ) as unknown as typeof page.click;
    const { launcher, browser } = fakeLauncher(page);
    const result = await runLiveCheck(
      {
        baseUrl: 'https://ejemplo.com',
        item: {
          itemId: 'item-live',
          interactions: [{ type: 'click', selector: '#comprar' }],
          expectedEvent: 'generate_lead',
        },
      },
      launcher
    );
    expect(result.passed).toBe(false);
    expect(result.error).toContain("waiting for locator('#comprar')");
    expect(browser.close).toHaveBeenCalled();
  });
});
