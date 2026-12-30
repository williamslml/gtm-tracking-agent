/**
 * runEventConfigPreview/browser_preview_event_config.
 * Mismo patrón de `launchBrowser` inyectado que browser.runner.test.ts, sin
 * depender de un Chromium real.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// El preview inyecta el SDK que trae el plugin, sin usar la red.
let mockSdkSource: () => string = () => 'window.__sdkInyectado = true;';

vi.mock('../src/browser/bundled-sdk.js', () => ({ bundledSdkSource: () => mockSdkSource() }));
vi.mock('../src/config/app.js', () => ({ APP_NAME: 'GTM Tracking Agent' }));

vi.mock('../src/browser/datalayer.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/datalayer.js')>()),
  waitForDataLayerEvent: vi.fn().mockResolvedValue(undefined),
  readDataLayer: vi.fn().mockResolvedValue([{ event: 'generate_lead' }]),
}));
vi.mock('../src/browser/route-interceptor.js', () => ({
  buildGtmRouteHandler: vi.fn(),
}));
// La guarda SSRF real (lib/ssrf-guard.ts) hace una resolución DNS real —
// tiene su propio test dedicado (tests/ssrf-guard.test.ts). Acá se mockea
// para que este archivo siga siendo determinístico y sin red, salvo en el
// caso puntual que prueba que runEventConfigPreview realmente la llama.
vi.mock('../src/lib/ssrf-guard.js', () => ({ assertPublicHttpUrl: vi.fn().mockResolvedValue(undefined) }));

import { waitForDataLayerEvent } from '../src/browser/datalayer.js';
import { assertPublicHttpUrl } from '../src/lib/ssrf-guard.js';
import { AppError } from '../src/lib/errors.js';
import { getSessionDataLayer, resetSessionsForTests, runEventConfigPreview } from '../src/browser/runner.js';
import { redirectWatch } from './helpers/browser.js';

function fakePage() {
  return {
    on: vi.fn(),
    goto: vi.fn().mockResolvedValue(undefined),
    click: vi.fn().mockResolvedValue(undefined),
    addScriptTag: vi.fn().mockResolvedValue(undefined),
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeLauncher(page: ReturnType<typeof fakePage>) {
  const context = {
    newPage: vi.fn().mockResolvedValue(page),
    route: vi.fn().mockResolvedValue(undefined),
    ...redirectWatch(),
    addInitScript: vi.fn().mockResolvedValue(undefined),
    exposeBinding: vi.fn(),
  };
  const browser = { newContext: vi.fn().mockResolvedValue(context), close: vi.fn().mockResolvedValue(undefined) };
  return { launcher: vi.fn().mockResolvedValue(browser), context, browser };
}

const eventConfig = { id: 'evt-1', name: 'test click', trigger: 'click', selector: '#btn-demo' };

afterEach(() => {
  resetSessionsForTests();
  vi.clearAllMocks();
  mockSdkSource = () => 'window.__sdkInyectado = true;';
});

describe('runEventConfigPreview', () => {
  it('pasa cuando el evento aparece en dataLayer: inyecta el SDK y llama registerEvent, sin tocar GTM', async () => {
    const page = fakePage();
    const { launcher, context } = fakeLauncher(page);

    const result = await runEventConfigPreview(
      {
        baseUrl: 'https://ejemplo.com',
        eventConfig,
        interactions: [{ type: 'click', selector: '#btn-demo' }],
        expectedEvent: 'generate_lead',
      },
      launcher
    );

    expect(result.passed).toBe(true);
    expect(result.observedDataLayer).toEqual([{ event: 'generate_lead' }]);
    expect(page.goto).toHaveBeenCalledWith('https://ejemplo.com/');
    expect(page.evaluate).toHaveBeenCalledWith('window.__sdkInyectado = true;');
    expect(page.addScriptTag).not.toHaveBeenCalled();
    // Se registra con un id y un nombre propios, para que no cuente lo que envíe el sitio.
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), {
      ...eventConfig,
      id: expect.stringMatching(/^evt-1_qp[0-9a-f]{8}$/),
      name: expect.stringMatching(/^test click_qp[0-9a-f]{8}$/),
    });
    expect(page.click).toHaveBeenCalledWith('#btn-demo');
    // El matcher sale del EventConfig (mismo par que empuja dispatch(): tipo
    // genérico + event_name en snake_case), no del expectedEvent crudo.
    expect(waitForDataLayerEvent).toHaveBeenCalledWith(
      page,
      { event: 'custom.track', eventName: expect.stringMatching(/^test_click_qp[0-9a-f]{8}$/) },
      expect.any(Number)
    );
    // La única ruta es la guarda de tráfico real: nunca liga un entorno de GTM
    // con el patrón de gtm.js, a diferencia de runQaSuite.
    expect(context.route.mock.calls).toEqual([
      ['**/*', expect.any(Function)],
      ['**/*', expect.any(Function)],
      [expect.any(RegExp), expect.any(Function)],
    ]);
  });

  it('no arranca el browser si el EventConfig está incompleto: devuelve el motivo real, no un timeout', async () => {
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const result = await runEventConfigPreview(
      {
        baseUrl: 'https://ejemplo.com',
        eventConfig: { id: 'evt-1', name: 'button_click', trigger: 'click' },
        interactions: [{ type: 'click', selector: '#btn-demo' }],
        expectedEvent: 'button_click',
      },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('selector');
    expect(launcher).not.toHaveBeenCalled();
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('falla con passed:false cuando el evento nunca llega, sin lanzar', async () => {
    vi.mocked(waitForDataLayerEvent).mockRejectedValueOnce(
      new Error('Timeout 5000ms exceeded while waiting for function to return true (dataLayer)')
    );
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    const result = await runEventConfigPreview(
      {
        baseUrl: 'https://ejemplo.com',
        eventConfig,
        interactions: [{ type: 'click', selector: '#btn-demo' }],
        expectedEvent: 'generate_lead',
      },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('Timeout');
  });

  it('si no se encuentra el SDK que trae el plugin, lanza AppError sin abrir ninguna sesión de navegador', async () => {
    mockSdkSource = () => {
      throw new AppError('CONFIG_ERROR', 'No se encontró el SDK');
    };
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    await expect(
      runEventConfigPreview(
        { baseUrl: 'https://ejemplo.com', eventConfig, interactions: [], expectedEvent: 'generate_lead' },
        launcher
      )
    ).rejects.toMatchObject({ name: 'AppError', code: 'CONFIG_ERROR' });
    expect(launcher).not.toHaveBeenCalled();
  });

  it('valida el baseUrl contra la guarda SSRF antes de tocar Playwright para nada, y propaga el rechazo', async () => {
    vi.mocked(assertPublicHttpUrl).mockRejectedValueOnce(
      new AppError('VALIDATION_ERROR', 'El dominio resuelve a una dirección privada — no se admite.')
    );
    const page = fakePage();
    const { launcher } = fakeLauncher(page);

    await expect(
      runEventConfigPreview(
        { baseUrl: 'http://169.254.169.254/latest/meta-data', eventConfig, interactions: [], expectedEvent: 'x' },
        launcher
      )
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
    expect(assertPublicHttpUrl).toHaveBeenCalledWith('http://169.254.169.254/latest/meta-data');
    expect(launcher).not.toHaveBeenCalled();
  });

  it('la sesión queda viva para browser_screenshot/get_datalayer', async () => {
    const page = fakePage();
    const { launcher, browser } = fakeLauncher(page);

    const result = await runEventConfigPreview(
      { baseUrl: 'https://ejemplo.com', eventConfig, interactions: [], expectedEvent: 'generate_lead' },
      launcher
    );

    expect(browser.close).not.toHaveBeenCalled();
    await expect(getSessionDataLayer(result.sessionId)).resolves.toBeDefined();
  });

  it('si Playwright no puede arrancar el browser, devuelve passed:false en vez de lanzar', async () => {
    const launcher = vi.fn().mockRejectedValue(new Error("Executable doesn't exist at /path/chromium"));

    const result = await runEventConfigPreview(
      { baseUrl: 'https://ejemplo.com', eventConfig, interactions: [], expectedEvent: 'generate_lead' },
      launcher
    );

    expect(result.passed).toBe(false);
    expect(result.error).toMatch(/^No se pudo iniciar la sesión de navegador\. .*vuelve a intentarlo/);
    expect(result.error).not.toContain('chromium');
  });
});
