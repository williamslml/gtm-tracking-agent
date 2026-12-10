/**
 * Estilos de etiquetado (gtm/tagging-style.ts y gtm/tagging-style-qa.ts):
 * qué admite cada propiedad, cuándo hace falta el SDK, cómo se detecta el
 * estilo de un contenedor y qué QA exige cada estilo. Cubre propiedades solo
 * sdk, solo native, híbridas con eventos mezclados en un mismo contenedor y un
 * contenedor que es constructor y de seguimiento a la vez.
 */
import { describe, it, expect } from 'vitest';
import type { tagmanager_v2 } from 'googleapis';
import {
  analyzeTaggingStyle,
  extractTagEventName,
  implicitTaggingStyle,
  normalizeTaggingStyles,
  taggingStylesOf,
  triggerTaggingStyle,
} from '../src/gtm/tagging-style.js';
import { resolveQaSpecTaggingStyle } from '../src/gtm/tagging-style-qa.js';
import type { QASpec } from '../src/gtm/types.js';

const SDK_ONLY = { taggingStyles: ['sdk' as const] };
const NATIVE_ONLY = { taggingStyles: ['native' as const] };
const HYBRID = { taggingStyles: ['sdk' as const, 'native' as const] };

function condition(arg0: string, arg1: string, type = 'equals'): tagmanager_v2.Schema$Condition {
  return {
    type,
    parameter: [
      { type: 'template', key: 'arg0', value: arg0 },
      { type: 'template', key: 'arg1', value: arg1 },
    ],
  };
}

const SDK_TAG: tagmanager_v2.Schema$Tag = {
  tagId: 'sdk',
  name: '[GTM Tracking Agent] SDK de Tracking',
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: '<script>window.trackerQueue=[];window.__trackingSdkDispatcher</script>' }],
  firingTriggerId: ['init'],
};
const CUSTOM_TRACK_TRIGGER: tagmanager_v2.Schema$Trigger = {
  triggerId: 'ct',
  type: 'customEvent',
  customEventFilter: [condition('{{_event}}', 'custom.track')],
};
const CLICK_TRIGGER: tagmanager_v2.Schema$Trigger = {
  triggerId: 'click',
  type: 'click',
  filter: [condition('{{Click Element}}', '#cta', 'cssSelector')],
};
const FORM_TRIGGER: tagmanager_v2.Schema$Trigger = { triggerId: 'form', type: 'FORM_SUBMISSION' };
const PAGEVIEW_ALL: tagmanager_v2.Schema$Trigger = { triggerId: 'pv', type: 'pageview' };

function ga4Event(tagId: string, eventName: string, triggerId: string): tagmanager_v2.Schema$Tag {
  return {
    tagId,
    name: `GA4 - ${eventName}`,
    type: 'gaawe',
    parameter: [{ type: 'template', key: 'eventName', value: eventName }],
    firingTriggerId: [triggerId],
  };
}

describe('estilos admitidos por la propiedad', () => {
  it('normaliza sin repetidos y en orden canónico, y rechaza vacío o desconocido', () => {
    expect(normalizeTaggingStyles(['native', 'sdk', 'native'])).toEqual(['sdk', 'native']);
    expect(() => normalizeTaggingStyles([])).toThrow();
    expect(() => normalizeTaggingStyles(['gtag'])).toThrow();
  });

  it('una fila sin el campo equivale a solo sdk', () => {
    expect(taggingStylesOf({})).toEqual(['sdk']);
    expect(taggingStylesOf({ taggingStyles: [] })).toEqual(['sdk']);
  });

  it('el estilo implícito existe solo cuando se admite uno', () => {
    expect(implicitTaggingStyle(SDK_ONLY)).toBe('sdk');
    expect(implicitTaggingStyle(NATIVE_ONLY)).toBe('native');
    expect(implicitTaggingStyle(HYBRID)).toBeNull();
  });
});

describe('triggerTaggingStyle y extractTagEventName', () => {
  it('clasifica activadores por estilo, sin importar cómo vienen escritos', () => {
    expect(triggerTaggingStyle(CUSTOM_TRACK_TRIGGER)).toBe('sdk');
    expect(triggerTaggingStyle(CLICK_TRIGGER)).toBe('native');
    expect(triggerTaggingStyle(FORM_TRIGGER)).toBe('native');
    expect(triggerTaggingStyle({ type: 'CUSTOM_EVENT', customEventFilter: [condition('{{_event}}', 'add_to_cart')] })).toBe(
      'native'
    );
    expect(triggerTaggingStyle(PAGEVIEW_ALL)).toBeNull();
    expect(triggerTaggingStyle({ type: 'PAGEVIEW', filter: [condition('{{Page Path}}', '/gracias')] })).toBe('native');
  });

  it('lee el nombre literal del evento de la etiqueta, nunca una variable', () => {
    expect(extractTagEventName(ga4Event('1', 'generate_lead', 'x'))).toBe('generate_lead');
    expect(
      extractTagEventName({ type: 'gaawe', parameter: [{ type: 'template', key: 'eventName', value: '{{DataLayer - event_name}}' }] })
    ).toBeNull();
    expect(extractTagEventName(SDK_TAG)).toBeNull();
  });
});

describe('analyzeTaggingStyle', () => {
  it('contenedor solo sdk: sugiere sdk', () => {
    const result = analyzeTaggingStyle({
      tag: [SDK_TAG, { tagId: 'ev', name: 'Click CTA', type: 'html', firingTriggerId: ['ct'] }, ga4Event('g', 'x', 'ct')],
      trigger: [CUSTOM_TRACK_TRIGGER],
    });
    expect(result).toMatchObject({ sdkInstalled: true, nativeEventCount: 0, suggestedStyles: ['sdk'] });
    expect(result.sdkEventCount).toBe(2);
  });

  it('contenedor solo nativo: sugiere native con ejemplos', () => {
    const result = analyzeTaggingStyle({
      tag: [ga4Event('a', 'cta_click', 'click'), ga4Event('b', 'form_sent', 'form'), ga4Event('pv', 'page_view', 'pv')],
      trigger: [CLICK_TRIGGER, FORM_TRIGGER, PAGEVIEW_ALL],
    });
    expect(result).toMatchObject({ sdkInstalled: false, sdkEventCount: 0, nativeEventCount: 2, suggestedStyles: ['native'] });
    expect(result.nativeExamples).toEqual([
      { tagName: 'GA4 - cta_click', eventName: 'cta_click', triggerType: 'click' },
      { tagName: 'GA4 - form_sent', eventName: 'form_sent', triggerType: 'FORM_SUBMISSION' },
    ]);
  });

  it('contenedor híbrido con eventos de los dos estilos: sugiere los dos', () => {
    const result = analyzeTaggingStyle({
      tag: [SDK_TAG, ga4Event('s', 'sdk_event', 'ct'), ga4Event('n', 'native_event', 'click')],
      trigger: [CUSTOM_TRACK_TRIGGER, CLICK_TRIGGER],
    });
    expect(result).toMatchObject({ sdkEventCount: 1, nativeEventCount: 1, suggestedStyles: ['sdk', 'native'] });
  });

  it('ignora etiquetas pausadas, Custom HTML con activador nativo y bases', () => {
    const result = analyzeTaggingStyle({
      tag: [
        { ...ga4Event('p', 'paused', 'click'), paused: true },
        { tagId: 'h', name: 'HTML', type: 'html', firingTriggerId: ['click'] },
        { tagId: 'b', name: 'GA4 - Base', type: 'googtag', firingTriggerId: ['click'] },
      ],
      trigger: [CLICK_TRIGGER],
    });
    expect(result).toMatchObject({ nativeEventCount: 0, suggestedStyles: ['sdk'] });
  });

  it('versión vacía: sugerencia por defecto', () => {
    expect(analyzeTaggingStyle({}).suggestedStyles).toEqual(['sdk']);
  });
});

describe('resolveQaSpecTaggingStyle', () => {
  const sdkSpec: QASpec = { baseUrl: 'https://sitio.com', interactions: [], expectedEvent: 'cta_click' };
  const nativeSpec: QASpec = {
    baseUrl: 'https://sitio.com',
    interactions: [{ type: 'click', selector: '#cta' }],
    expectedEvent: '',
    taggingStyle: 'native',
    platformExpectations: [{ platform: 'ga4', event: 'cta_click', params: { section: 'home' } }],
  };

  it('sin estilo explícito toma el único admitido, o sdk en una híbrida', () => {
    expect(resolveQaSpecTaggingStyle(SDK_ONLY, sdkSpec).taggingStyle).toBe('sdk');
    expect(resolveQaSpecTaggingStyle(HYBRID, sdkSpec).taggingStyle).toBe('sdk');
    const withoutStyle: QASpec = { ...nativeSpec, taggingStyle: undefined };
    expect(resolveQaSpecTaggingStyle(NATIVE_ONLY, withoutStyle).taggingStyle).toBe('native');
  });

  it('híbrida: acepta eventos de los dos estilos en el mismo contenedor', () => {
    expect(resolveQaSpecTaggingStyle(HYBRID, nativeSpec).taggingStyle).toBe('native');
    expect(resolveQaSpecTaggingStyle(HYBRID, { ...sdkSpec, taggingStyle: 'sdk' }).taggingStyle).toBe('sdk');
  });

  it('rechaza un estilo que la propiedad no admite', () => {
    expect(() => resolveQaSpecTaggingStyle(SDK_ONLY, nativeSpec)).toThrow(/no admite el estilo nativo/);
    expect(() => resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...sdkSpec, taggingStyle: 'sdk' })).toThrow(/solo admite el estilo nativo/);
  });

  it('un evento nativo exige el hit de la plataforma con su evento y no lleva eventConfig', () => {
    expect(() =>
      resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...nativeSpec, platformExpectations: [{ platform: 'ga4' }] })
    ).toThrow(/hit de la plataforma/);
    expect(() =>
      resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...nativeSpec, platformExpectations: undefined, networkMatch: ['google-analytics.com'] })
    ).toThrow(/hit de la plataforma/);
    expect(
      resolveQaSpecTaggingStyle(NATIVE_ONLY, {
        ...nativeSpec,
        platformExpectations: undefined,
        networkMatchAll: ['en=cta_click', 'ep.section=home'],
      }).taggingStyle
    ).toBe('native');
    expect(() =>
      resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...nativeSpec, eventConfig: { id: 'x', name: 'x', trigger: 'click' } })
    ).toThrow(/eventConfig/);
  });
});
