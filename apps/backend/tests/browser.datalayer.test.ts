/**
 * Ver ARCHITECTURE.md sección 7.4 — timing en SPAs, esperar el evento no un tiempo fijo.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Page } from 'playwright';
import { buildDataLayerMatcher, readDataLayer, toSnakeCase, waitForDataLayerEvent } from '../src/browser/datalayer.js';

describe('readDataLayer', () => {
  it('evalúa window.dataLayer en la página', async () => {
    const evaluate = vi.fn().mockResolvedValue([{ event: 'page_view' }]);
    const page = { evaluate } as unknown as Page;

    const result = await readDataLayer(page);

    expect(result).toEqual([{ event: 'page_view' }]);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});

describe('waitForDataLayerEvent', () => {
  it('espera con waitForFunction pasando el nombre del evento y el timeout', async () => {
    const waitForFunction = vi.fn().mockResolvedValue(undefined);
    const page = { waitForFunction } as unknown as Page;

    await waitForDataLayerEvent(page, 'generate_lead', 3000);

    expect(waitForFunction).toHaveBeenCalledWith(expect.any(Function), 'generate_lead', {
      timeout: 3000,
      polling: 100,
    });
  });

  it('usa 5000ms por defecto si no se pasa timeout', async () => {
    const waitForFunction = vi.fn().mockResolvedValue(undefined);
    const page = { waitForFunction } as unknown as Page;

    await waitForDataLayerEvent(page, 'purchase');

    expect(waitForFunction).toHaveBeenCalledWith(expect.any(Function), 'purchase', { timeout: 5000, polling: 100 });
  });

  it('el matcher del SDK exige tipo + event_name: otro custom.track NO pasa (falso positivo real)', async () => {
    const waitForFunction = vi.fn().mockResolvedValue(undefined);
    const page = { waitForFunction } as unknown as Page;

    await waitForDataLayerEvent(page, { event: 'custom.track', eventName: 'button_click_hero' });

    const predicate = waitForFunction.mock.calls[0][0] as (m: unknown) => boolean;
    (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [
      { event: 'gtm.js' },
      { event: 'custom.track', event_name: 'otro_evento' },
    ];

    expect(predicate({ event: 'custom.track', eventName: 'button_click_hero' })).toBe(false);

    (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [
      { event: 'custom.track', event_name: 'button_click_hero', event_data: { button_text: 'Cotizar' } },
    ];

    expect(predicate({ event: 'custom.track', eventName: 'button_click_hero' })).toBe(true);

    delete (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer;
  });

  it('el string sigue siendo el evento crudo del dataLayer (evento externo, no del SDK)', async () => {
    const waitForFunction = vi.fn().mockResolvedValue(undefined);
    const page = { waitForFunction } as unknown as Page;

    await waitForDataLayerEvent(page, 'generate_lead');

    const predicate = waitForFunction.mock.calls[0][0] as (m: unknown) => boolean;
    (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [{ event: 'page_view' }, { event: 'generate_lead' }];
    expect(predicate('generate_lead')).toBe(true);

    // Un evento del SDK con ese nombre NO alcanza: sin eventConfig no se
    // sabe qué tipo/nombre esperaba el cliente.
    (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [{ event: 'custom.track', event_name: 'generate_lead' }];
    expect(predicate('generate_lead')).toBe(false);

    delete (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer;
  });
});

describe('buildDataLayerMatcher', () => {
  it('arma el par tipo+event_name desde el EventConfig (name en snake_case)', () => {
    expect(buildDataLayerMatcher('lo que sea', { id: 'x', name: 'button_click - Hero Comenzar a estudiar' })).toEqual({
      event: 'custom.track',
      eventName: 'button_click_hero_comenzar_a_estudiar',
    });
  });

  it('usa ecommerce.track cuando eventType es ecommerce', () => {
    expect(buildDataLayerMatcher('purchase', { name: 'purchase', eventType: 'ecommerce' })).toEqual({
      event: 'ecommerce.track',
      eventName: 'purchase',
    });
  });

  it('cae al expectedEvent crudo sin eventConfig o sin name (evento ya existente en el contenedor)', () => {
    expect(buildDataLayerMatcher('generate_lead')).toBe('generate_lead');
    expect(buildDataLayerMatcher('generate_lead', { id: 'x', trigger: 'click' })).toBe('generate_lead');
  });
});

describe('toSnakeCase', () => {
  it('mismo algoritmo que el SDK: diacríticos fuera, separadores colapsados, sin guion bajo final', () => {
    expect(toSnakeCase('Mi Evento')).toBe('mi_evento');
    expect(toSnakeCase('Confirmación de compra')).toBe('confirmacion_de_compra');
    expect(toSnakeCase('  Botón -- Principal  ')).toBe('boton_principal');
    expect(toSnakeCase('')).toBe('');
  });
});
