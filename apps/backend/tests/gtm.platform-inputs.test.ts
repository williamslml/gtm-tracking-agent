/**
 * Inputs por plataforma y "¿esta plataforma pide nombre de evento?".
 *
 * Pedido explícito del usuario (2026-09-17): "en algunos casos especiales se
 * necesita el conversion label id, pídelo, también creo en Floodlight, analiza
 * todas las plataformas; acá por ejemplo no piden el nombre del evento" — el
 * caso testigo es Google Ads (ID de conversión + label, sin nombre de evento).
 */
import { describe, it, expect } from 'vitest';

import {
  PLATFORM_EVENT_NAME_MODE,
  buildCustomEventVariableName,
  PLATFORM_CATALOG,
  PLATFORM_INPUTS,
  SUPPORTED_PLATFORMS,
} from '../src/gtm/platform-catalog.js';

describe('PLATFORM_INPUTS', () => {
  it('Google Ads pide ID de conversión + conversion label (el label es por conversión, no por cuenta)', () => {
    expect(PLATFORM_INPUTS.google_ads.map((input) => input.key)).toEqual(['conversionId', 'conversionLabel']);
    expect(PLATFORM_INPUTS.google_ads.every((input) => input.required)).toBe(true);
  });

  it('Floodlight pide advertiser ID + activity group tag + activity tag', () => {
    expect(PLATFORM_INPUTS.floodlight.map((input) => input.key)).toEqual([
      'advertiserId',
      'activityGroupTag',
      'activityTag',
    ]);
  });

  it('LinkedIn pide partner ID + ID de conversión; Clarity solo el project ID', () => {
    expect(PLATFORM_INPUTS.linkedin.map((input) => input.key)).toEqual(['partnerId', 'linkedinConversionId']);
    expect(PLATFORM_INPUTS.clarity.map((input) => input.key)).toEqual(['projectId']);
  });

  it('todas las plataformas declaran al menos un input, con label y ejemplo de formato', () => {
    for (const platform of SUPPORTED_PLATFORMS) {
      const inputs = PLATFORM_INPUTS[platform];
      expect(inputs.length).toBeGreaterThan(0);
      expect(inputs.every((input) => input.label.length > 0 && input.hint.length > 0)).toBe(true);
    }
  });
});

describe('forEvents (datos que sólo hacen falta para los tags de evento, no para la base)', () => {
  it('el conversion label de Ads es forEvents: la base sale sólo con el AW-', () => {
    const conversionId = PLATFORM_INPUTS.google_ads.find((input) => input.key === 'conversionId');
    const conversionLabel = PLATFORM_INPUTS.google_ads.find((input) => input.key === 'conversionLabel');

    expect(conversionId?.forEvents).toBeUndefined();
    expect(conversionLabel?.forEvents).toBe(true);
  });

  it('Floodlight marca el activity group tag y el activity tag, nunca el advertiser ID', () => {
    const byKey = Object.fromEntries(PLATFORM_INPUTS.floodlight.map((input) => [input.key, input]));

    expect(byKey.advertiserId?.forEvents).toBeUndefined();
    expect(byKey.activityGroupTag?.forEvents).toBe(true);
    expect(byKey.activityTag?.forEvents).toBe(true);
  });

  it('LinkedIn marca el ID de conversión, nunca el partner ID', () => {
    const byKey = Object.fromEntries(PLATFORM_INPUTS.linkedin.map((input) => [input.key, input]));

    expect(byKey.partnerId?.forEvents).toBeUndefined();
    expect(byKey.linkedinConversionId?.forEvents).toBe(true);
  });
});

describe('PLATFORM_EVENT_NAME_MODE', () => {
  it('Meta usa modos: nativo/custom (texto) / variable', () => {
    expect(PLATFORM_EVENT_NAME_MODE.meta).toMatchObject({
      kind: 'modes',
      standardField: 'standardEventName',
      customField: 'customEventName',
      variableField: 'variableEventName',
    });
  });

  it('TikTok es macro-only: un evento custom necesita constante + macro', () => {
    expect(PLATFORM_EVENT_NAME_MODE.tiktok).toMatchObject({ kind: 'macro-only', field: 'event' });
    expect(buildCustomEventVariableName('tiktok', 'registro_exitoso')).toBe('TikTok - RegistroExitoso');
  });

  it('Bing y GA4 llevan el nombre en un campo de texto libre', () => {
    expect(PLATFORM_EVENT_NAME_MODE.bing).toMatchObject({ kind: 'literal-field', field: 'customEventAction' });
    expect(PLATFORM_EVENT_NAME_MODE.ga4).toMatchObject({ kind: 'literal-field', field: 'eventName' });
  });
});

describe('catálogo — consistencia', () => {
  it('cada plataforma tiene id, label, base, eventos y fuente documentada', () => {
    for (const spec of PLATFORM_CATALOG) {
      expect(spec.id).toBeTruthy();
      expect(spec.label).toBeTruthy();
      expect(spec.base).not.toBeNull();
      expect(Array.isArray(spec.events)).toBe(true);
      expect(spec.sourceUrl.length).toBeGreaterThan(0);
    }
  });

  it('Clarity es la única sin tags de evento', () => {
    const sinEventos = PLATFORM_CATALOG.filter((spec) => spec.events.length === 0).map((spec) => spec.id);
    expect(sinEventos).toEqual(['clarity']);
  });
});
