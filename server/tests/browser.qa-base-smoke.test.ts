/**
 * Modo smoke del QA para **tags base**: una base
 * (Clarity, Meta, TikTok, UET, Google Tag de GA4/Ads) no emite evento al
 * dataLayer, así que se valida por red — que la página dispare un request al
 * dominio de la plataforma.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

import { runQaSuite } from '../src/browser/runner.js';
import { redirectWatch, routeServing } from './helpers/browser.js';

// Sin DNS real: la guarda SSRF tiene sus propias pruebas.
vi.mock('../src/lib/ssrf-guard.js', () => ({ assertPublicHttpUrl: vi.fn().mockResolvedValue(undefined) }));

const PREVIOUS_TIMEOUT = process.env.QA_TARGET_TIMEOUT_MS;

function fakeLauncher(emitsRequest: boolean) {
  // Como en Playwright, un listener nuevo no reemplaza a los anteriores.
  const requestHandlers: Array<(request: { url: () => string; method: () => string }) => void> = [];
  const page = {
    on: vi.fn((event: string, handler: never) => {
      if (event === 'request') requestHandlers.push(handler);
    }),
    goto: vi.fn(async () => {
      if (!emitsRequest) return;
      for (const handler of requestHandlers)
        handler({ url: () => 'https://www.clarity.ms/collect', method: () => 'POST' });
    }),
    // Los hooks de JS no capturan nada en el fake (ver finalize en runner.ts).
    evaluate: vi.fn(async () => []),
    waitForFunction: vi.fn(async () => undefined),
    // Gracia de tracking antes de cerrar el item (ver runner.ts).
    waitForTimeout: vi.fn(async () => undefined),
  };
  const context = {
    newPage: vi.fn(async () => page),
    route: vi.fn(routeServing('GTM-PRUEBA')),
    // Los hooks de JS del QA se instalan siempre (ver runner.ts + tracking/js-hooks.ts).
    ...redirectWatch(),
    addInitScript: vi.fn(async () => undefined),
    exposeBinding: vi.fn(async () => undefined),
  };
  const browser = { newContext: vi.fn(async () => context), close: vi.fn(async () => undefined) };
  return { launcher: vi.fn(async () => browser), page };
}

beforeEach(() => {
  process.env.QA_TARGET_TIMEOUT_MS = '400';
});

afterAll(() => {
  process.env.QA_TARGET_TIMEOUT_MS = PREVIOUS_TIMEOUT;
});

const BASE_ITEM = {
  itemId: 'base-clarity',
  interactions: [],
  expectedEvent: '',
  networkMatch: ['clarity.ms'],
};

describe('runQaSuite — modo smoke de tags base', () => {
  it('pasa cuando la página dispara un request al dominio de la plataforma (sin evento en el dataLayer)', async () => {
    const { launcher, page } = fakeLauncher(true);

    const [result] = await runQaSuite(
      { baseUrl: 'https://ejemplo.com', authorizationCode: 'auth', environmentId: '1', items: [BASE_ITEM] },
      launcher as never
    );

    expect(result).toMatchObject({ itemId: 'base-clarity', passed: true, expectedEvent: '' });
    expect(result.observedDataLayer).toEqual([]);
    // No espera ningún evento: el modo smoke no usa el matcher del dataLayer.
    expect(page.waitForFunction).not.toHaveBeenCalled();
  });

  it('falla con un mensaje claro cuando la base no dispara (no se ve el request)', async () => {
    const { launcher } = fakeLauncher(false);

    const [result] = await runQaSuite(
      { baseUrl: 'https://ejemplo.com', authorizationCode: 'auth', environmentId: '1', items: [BASE_ITEM] },
      launcher as never
    );

    expect(result.passed).toBe(false);
    expect(result.error).toContain('clarity.ms');
  });

  it('un item con evento esperado sigue usando el matcher del dataLayer (no el smoke)', async () => {
    const { launcher, page } = fakeLauncher(true);

    const [result] = await runQaSuite(
      {
        baseUrl: 'https://ejemplo.com',
        authorizationCode: 'auth',
        environmentId: '1',
        items: [
          {
            itemId: 'evento-1',
            interactions: [],
            expectedEvent: 'generate_lead',
            networkMatch: ['clarity.ms'],
          },
        ],
      },
      launcher as never
    );

    expect(result.passed).toBe(true);
    // Con `expectedEvent` presente se espera el evento (matcher del dataLayer),
    // nunca el modo smoke por red.
    expect(page.waitForFunction).toHaveBeenCalled();
  });
});
