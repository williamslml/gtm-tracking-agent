/**
 * Convención de nombres de los tags de destino y de los eventos por plataforma
 * (pedido explícito del usuario, 2026-09-17):
 *
 * - Analítica (GA4): eventos en `snake_case`, tag
 *   `[PLATAFORMA] - [CUSTOM|ECOMMERCE] - [evento]` (+ sección al final si es
 *   Custom, sin slash inicial).
 * - Resto (Ads, píxeles, etc.): tag `[PLATAFORMA] - [Evento]` y, si el evento
 *   es custom, PascalCase descriptivo (nunca `button_click`).
 * - Los eventos NATIVOS de la plataforma se usan tal cual (`Purchase`).
 */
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
    // lo controla el prompt; acá solo se garantiza el formato).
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
    // se reportara como "evento no nativo" (bug real, 2026-09-19).
    expect(PLATFORM_NATIVE_EVENTS.meta).toHaveLength(18);
    expect(PLATFORM_NATIVE_EVENTS.tiktok).toHaveLength(21);
    expect(PLATFORM_NATIVE_EVENTS.bing).toHaveLength(23);
  });

  it('incluye los nombres nativos clave con su casing exacto', () => {
    expect(PLATFORM_NATIVE_EVENTS.meta).toEqual(
      expect.arrayContaining(['Purchase', 'Lead', 'AddToCart', 'InitiateCheckout', 'CompleteRegistration'])
    );
    expect(PLATFORM_NATIVE_EVENTS.tiktok).toEqual(expect.arrayContaining(['CompletePayment', 'Purchase', 'ViewContent']));
    expect(PLATFORM_NATIVE_EVENTS.ga4).toEqual(expect.arrayContaining(['purchase', 'add_to_cart', 'generate_lead']));
    expect(PLATFORM_NATIVE_EVENTS.bing).toEqual(expect.arrayContaining(['purchase', 'generate_lead', 'add_to_cart']));
  });

  it('las plataformas que se identifican por ID no declaran lista de eventos', () => {
    for (const platform of ['google_ads', 'floodlight', 'clarity', 'linkedin'] as const) {
      expect(PLATFORM_NATIVE_EVENTS[platform]).toEqual([]);
    }
  });
});

