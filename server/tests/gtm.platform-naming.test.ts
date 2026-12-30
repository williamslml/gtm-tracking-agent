/** Nombres de tags y eventos por plataforma: snake_case en GA4, PascalCase en publicidad y nativos sin cambios. */
import { describe, it, expect } from 'vitest';

import {
  PLATFORM_NATIVE_EVENTS,
  toPascalCaseEventName,
  toPlatformEventName,
  toSnakeCaseEventName,
} from '../src/gtm/platform-catalog.js';

describe('toSnakeCaseEventName / toPascalCaseEventName', () => {
  it('normaliza a snake_case (analítica)', () => {
    expect(toSnakeCaseEventName('RegistroExitoso')).toBe('registro_exitoso');
    expect(toSnakeCaseEventName('registro exitoso')).toBe('registro_exitoso');
    expect(toSnakeCaseEventName('add-to-cart')).toBe('add_to_cart');
  });

  it('normaliza a PascalCase descriptivo (Ads y otras plataformas)', () => {
    expect(toPascalCaseEventName('registro_exitoso')).toBe('RegistroExitoso');
    expect(toPascalCaseEventName('plan seleccionado')).toBe('PlanSeleccionado');
    expect(toPascalCaseEventName('formulario-enviado')).toBe('FormularioEnviado');
    // Un nombre genérico sigue siendo PascalCase (la convención prohíbe usarlo,
    // lo controla la skill; aquí solo se garantiza el formato).
    expect(toPascalCaseEventName('button_click')).toBe('ButtonClick');
  });
});

describe('toPlatformEventName', () => {
  it('usa snake_case en analítica y PascalCase en el resto', () => {
    expect(toPlatformEventName('ga4', 'RegistroExitoso')).toBe('registro_exitoso');
    expect(toPlatformEventName('google_ads', 'registro_exitoso')).toBe('RegistroExitoso');
    expect(toPlatformEventName('meta', 'plan_seleccionado')).toBe('PlanSeleccionado');
  });
});

describe('PLATFORM_NATIVE_EVENTS (listas completas, con fuente)', () => {
  it('carga las listas nativas completas', () => {
    expect(PLATFORM_NATIVE_EVENTS.ga4).toHaveLength(36);
    // 18 con `PageView`: faltaba en la lista y hacía que el PageView de la base
    // se reportara como "evento no nativo".
    expect(PLATFORM_NATIVE_EVENTS.meta).toHaveLength(18);
    expect(PLATFORM_NATIVE_EVENTS.tiktok).toHaveLength(21);
    expect(PLATFORM_NATIVE_EVENTS.bing).toHaveLength(23);
  });

  it('incluye los nombres nativos clave con su casing exacto', () => {
    expect(PLATFORM_NATIVE_EVENTS.meta).toEqual(
      expect.arrayContaining(['Purchase', 'Lead', 'AddToCart', 'InitiateCheckout', 'CompleteRegistration'])
    );
    expect(PLATFORM_NATIVE_EVENTS.tiktok).toEqual(
      expect.arrayContaining(['CompletePayment', 'Purchase', 'ViewContent'])
    );
    expect(PLATFORM_NATIVE_EVENTS.ga4).toEqual(expect.arrayContaining(['purchase', 'add_to_cart', 'generate_lead']));
    expect(PLATFORM_NATIVE_EVENTS.bing).toEqual(expect.arrayContaining(['purchase', 'generate_lead', 'add_to_cart']));
  });

  it('las plataformas que se identifican por ID no declaran lista de eventos', () => {
    for (const platform of ['google_ads', 'floodlight', 'clarity', 'linkedin'] as const) {
      expect(PLATFORM_NATIVE_EVENTS[platform]).toEqual([]);
    }
  });
});
