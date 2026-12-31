/** Se espera el evento, no un tiempo fijo: así funciona también en una SPA. */
import { describe, it, expect, vi } from 'vitest';
import type { Page } from 'playwright';
import {
  buildDataLayerMatcher,
  matchesDataLayerEntry,
  readDataLayer,
  toSnakeCase,
  waitForDataLayerEvent,
} from '../src/browser/datalayer.js';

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

  it('sin eventConfig acepta el evento del sitio y el par del SDK con ese event_name', async () => {
    const waitForFunction = vi.fn().mockResolvedValue(undefined);
    const page = { waitForFunction } as unknown as Page;

    await waitForDataLayerEvent(page, 'generate_lead');

    const predicate = waitForFunction.mock.calls[0][0] as (m: unknown) => boolean;
    (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [
      { event: 'page_view' },
      { event: 'generate_lead' },
    ];
    expect(predicate('generate_lead')).toBe(true);

    for (const event of ['custom.track', 'ecommerce.track']) {
      (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [{ event, event_name: 'generate_lead' }];
      expect(predicate('generate_lead')).toBe(true);
      expect(matchesDataLayerEntry({ event, event_name: 'generate_lead' }, 'generate_lead')).toBe(true);
    }

    // Ni otro nombre ni otro tipo de evento.
    for (const entry of [
      { event: 'custom.track', event_name: 'otro' },
      { event: 'otro.track', event_name: 'generate_lead' },
    ]) {
      (globalThis as unknown as { dataLayer?: unknown[] }).dataLayer = [entry];
      expect(predicate('generate_lead')).toBe(false);
      expect(matchesDataLayerEntry(entry, 'generate_lead')).toBe(false);
    }

    // Con eventConfig sigue exigiendo su tipo y su nombre.
    const config = { id: 'x', name: 'generate_lead' };
    expect(matchesDataLayerEntry({ event: 'generate_lead' }, 'generate_lead', config)).toBe(false);
    expect(
      matchesDataLayerEntry({ event: 'ecommerce.track', event_name: 'generate_lead' }, 'generate_lead', config)
    ).toBe(false);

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
