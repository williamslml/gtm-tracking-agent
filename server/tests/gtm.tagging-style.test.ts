/** Estilos de etiquetado: qué admite cada propiedad, cómo se detecta y qué QA exige cada uno. */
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
import { assertSpecProvesTag, firesOnPageLoad, resolveQaSpecTaggingStyle } from '../src/gtm/tagging-style-qa.js';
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
  parameter: [
    { type: 'template', key: 'html', value: '<script>window.trackerQueue=[];window.__trackingSdkDispatcher</script>' },
  ],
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
  it('clasifica triggers por estilo, sin importar cómo vienen escritos', () => {
    expect(triggerTaggingStyle(CUSTOM_TRACK_TRIGGER)).toBe('sdk');
    expect(triggerTaggingStyle(CLICK_TRIGGER)).toBe('native');
    expect(triggerTaggingStyle(FORM_TRIGGER)).toBe('native');
    expect(
      triggerTaggingStyle({ type: 'CUSTOM_EVENT', customEventFilter: [condition('{{_event}}', 'add_to_cart')] })
    ).toBe('native');
    expect(triggerTaggingStyle(PAGEVIEW_ALL)).toBeNull();
    expect(triggerTaggingStyle({ type: 'PAGEVIEW', filter: [condition('{{Page Path}}', '/gracias')] })).toBe('native');
  });

  it('lee el nombre literal del evento del tag, nunca una variable', () => {
    expect(extractTagEventName(ga4Event('1', 'generate_lead', 'x'))).toBe('generate_lead');
    expect(
      extractTagEventName({
        type: 'gaawe',
        parameter: [{ type: 'template', key: 'eventName', value: '{{DataLayer - event_name}}' }],
      })
    ).toBeNull();
    expect(extractTagEventName(SDK_TAG)).toBeNull();
  });
});

describe('analyzeTaggingStyle', () => {
  it('contenedor solo sdk: sugiere sdk', () => {
    const result = analyzeTaggingStyle({
      tag: [
        SDK_TAG,
        { tagId: 'ev', name: 'Click CTA', type: 'html', firingTriggerId: ['ct'] },
        ga4Event('g', 'x', 'ct'),
      ],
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
    expect(result).toMatchObject({
      sdkInstalled: false,
      sdkEventCount: 0,
      nativeEventCount: 2,
      suggestedStyles: ['native'],
    });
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

  it('ignora tags pausados, Custom HTML con trigger nativo y bases', () => {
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
    expect(() => resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...sdkSpec, taggingStyle: 'sdk' })).toThrow(
      /solo admite el estilo nativo/
    );
  });

  it('un evento nativo exige el hit de la plataforma con su evento y no lleva eventConfig', () => {
    const click = { type: 'gaawe', parameter: [{ key: 'eventName', value: 'cta_click' }] };
    for (const weak of [
      { platformExpectations: [{ platform: 'ga4' as const }] },
      { platformExpectations: undefined, networkMatch: ['google-analytics.com'] },
    ]) {
      expect(() => assertSpecProvesTag({ ...nativeSpec, ...weak }, click)).toThrow(/no demuestra/);
    }
    expect(() =>
      assertSpecProvesTag({ ...nativeSpec, platformExpectations: [{ platform: 'ga4', event: 'page_view' }] }, click)
    ).toThrow(/«cta_click»/);
    expect(() =>
      resolveQaSpecTaggingStyle(NATIVE_ONLY, { ...nativeSpec, platformExpectations: undefined, networkMatch: ['http'] })
    ).toThrow(/hit de la plataforma/);
    expect(() =>
      resolveQaSpecTaggingStyle(NATIVE_ONLY, {
        ...nativeSpec,
        platformExpectations: undefined,
        networkMatchAll: ['http', 'google-analytics.com'],
      })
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

  it('un tag base se prueba viendo cargar su plataforma; una conversión en todas las páginas, no', () => {
    const domain = { ...nativeSpec, platformExpectations: undefined, networkMatch: ['facebook.com'] };
    const everyPage = (type: string, ...parameter: Array<{ key: string; value: string }>) => ({
      type,
      parameter,
      firingTriggerId: ['2147479553'],
    });
    const prove = (tag: ReturnType<typeof everyPage>, spec = domain) =>
      assertSpecProvesTag(spec, tag, { onPageLoad: firesOnPageLoad(tag, []) });
    expect(resolveQaSpecTaggingStyle(NATIVE_ONLY, domain).taggingStyle).toBe('native');
    const at = (host: string) => ({ ...domain, networkMatch: [host] });
    expect(() => prove(everyPage('googtag'), at('google-analytics.com'))).not.toThrow();
    expect(() => prove(everyPage('cvt_5RM3Q', { key: 'pixelId', value: '1' }))).not.toThrow();
    expect(() => prove(everyPage('baut', { key: 'eventType', value: 'PAGE_LOAD' }), at('bat.bing.com'))).not.toThrow();
    expect(() => prove(everyPage('googtag'), { ...domain, networkMatch: ['http'] })).toThrow(/tag base/);
    expect(() => prove(everyPage('googtag'), at('www.googletagmanager.com'))).toThrow(/tag base/);
    // Un dominio que solo termina igual no es el de la plataforma.
    expect(() => prove(everyPage('googtag'), at('migoogle-analytics.com'))).toThrow(/tag base/);
    expect(() => prove(everyPage('awct'))).toThrow(/no demuestra/);
    expect(() => prove(everyPage('cvt_5RM3Q', { key: 'standardEventName', value: 'Lead' }))).toThrow(/no demuestra/);
    const onClick = { type: 'cvt_5RM3Q', firingTriggerId: ['8'] };
    expect(firesOnPageLoad(onClick, [{ triggerId: '8', type: 'click' }])).toBe(false);
    expect(() => assertSpecProvesTag(domain, onClick)).toThrow(/no demuestra/);
  });

  it('la prueba tiene que buscar lo que envía ese tag, en su plataforma', () => {
    const tag = (type: string, ...parameter: Array<[string, string]>) => ({
      type,
      firingTriggerId: ['8'],
      parameter: parameter.map(([key, value]) => ({ key, value })),
    });
    const prove =
      (
        subject: ReturnType<typeof tag>,
        expectation: NonNullable<QASpec['platformExpectations']>[number],
        templatePlatform: string | null = null
      ) =>
      () =>
        assertSpecProvesTag({ ...nativeSpec, platformExpectations: [expectation] }, subject, { templatePlatform });
    const ads = tag('awct', ['conversionId', '123456789'], ['conversionLabel', 'AbCdEfGh']);
    expect(prove(ads, { platform: 'ga4', event: 'page_view' })).toThrow(/otra plataforma/);
    expect(prove(ads, { platform: 'google_ads', event: 'conversion' })).toThrow(/«AbCdEfGh»/);
    expect(prove(ads, { platform: 'google_ads', event: 'AbCdEfGh' })).not.toThrow();
    const lead = tag('cvt_X', ['eventName', 'standard'], ['standardEventName', 'Lead']);
    expect(prove(lead, { platform: 'meta', event: 'PageView' }, 'meta')).toThrow(/«Lead»/);
    expect(prove(lead, { platform: 'meta', event: 'Lead' }, 'meta')).not.toThrow();
    const custom = tag(
      'cvt_X',
      ['eventName', 'custom'],
      ['standardEventName', 'PageView'],
      ['customEventName', 'Cotizar']
    );
    expect(prove(custom, { platform: 'meta', event: 'Cotizar' }, 'meta')).not.toThrow();
    const dynamic = tag('gaawe', ['eventName', '{{Evento}}']);
    expect(prove(dynamic, { platform: 'ga4', event: 'page_view' })).toThrow(/busca la visita/);
    expect(prove(dynamic, { platform: 'ga4', event: 'compra' })).not.toThrow();
    const pixel = tag('html', ['html', "<script>fbq('track', 'Lead')</script>"]);
    expect(prove(pixel, { platform: 'meta', event: 'PageView' })).toThrow(/«Lead»/);
    expect(() =>
      assertSpecProvesTag({ ...nativeSpec, platformExpectations: undefined, expectedEvent: 'lead' }, pixel)
    ).toThrow(/no demuestra/);
    const sdk = tag('html', ['html', '<script>tracker.registerEvent({})</script>']);
    expect(() => assertSpecProvesTag({ ...nativeSpec, eventConfig: undefined }, sdk)).toThrow(/eventConfig/);
  });

  it('distingue la base de una conversión en LinkedIn, X, Clarity y código propio', () => {
    const template =
      (platform: string, parameter: Array<{ key: string; value: string }>, onPageLoad = false) =>
      (spec: Partial<QASpec>) =>
      () =>
        assertSpecProvesTag(
          { ...nativeSpec, platformExpectations: undefined, ...spec },
          { type: 'cvt_X', parameter, firingTriggerId: ['8'] },
          { onPageLoad, templatePlatform: platform }
        );
    const conversion = template(
      'linkedin',
      [
        { key: 'partnerId', value: '55555' },
        { key: 'conversionId', value: '777' },
      ],
      true
    );
    expect(conversion({ networkMatch: ['linkedin.com'] })).toThrow(/no demuestra/);
    expect(conversion({ platformExpectations: [{ platform: 'linkedin', event: '999' }] })).toThrow(/«777»/);
    expect(conversion({ platformExpectations: [{ platform: 'linkedin', event: '777' }] })).not.toThrow();
    // Una base puede esperar el evento del consentimiento.
    const clarity = template('clarity', [{ key: 'projectId', value: 'abc123' }]);
    expect(clarity({ platformExpectations: [{ platform: 'clarity', accountId: 'abc123' }] })).not.toThrow();
    expect(clarity({ networkMatch: ['clarity.ms'] })).not.toThrow();
    const html = (code: string, onPageLoad: boolean) => (spec: Partial<QASpec>) => () =>
      assertSpecProvesTag(
        { ...nativeSpec, platformExpectations: undefined, ...spec },
        { type: 'html', parameter: [{ key: 'html', value: `<script>${code}</script>` }] },
        { onPageLoad }
      );
    expect(html("pintrk('load','261');pintrk('page');", true)({ networkMatch: ['ct.pinterest.com'] })).not.toThrow();
    expect(html("pintrk('track','checkout')", false)({ expectedEvent: 'compra_ok' })).toThrow(/no demuestra/);
    expect(html("img.src='https://x.test/p'", false)({ expectedEvent: 'compra_ok' })).toThrow(
      /aunque el tag no dispare/
    );
    expect(html("dataLayer.push({event:'compra_ok'})", true)({ expectedEvent: 'compra_ok' })).not.toThrow();
    const remarketing = { type: 'sp', parameter: [{ key: 'conversionId', value: '123456789' }] };
    expect(() =>
      assertSpecProvesTag(
        { ...nativeSpec, platformExpectations: [{ platform: 'google_ads', accountId: 'AW-123456789' }] },
        remarketing
      )
    ).not.toThrow();
  });
});
