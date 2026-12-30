/** Triggers nativos: datos que se envían a la API, validaciones previas y variables integradas. */
import { describe, it, expect } from 'vitest';
import { triggerConfigToPayload } from '../src/gtm/mappers.js';
import {
  ALL_PAGES_AUTO_EVENT_FILTER,
  assertSafeCssSelector,
  assertValidTriggerConfig,
  builtInTypesForNames,
  completeListenerTrigger,
  normalizeTriggerType,
  referencedVariableNames,
  resolveBuiltInVariableType,
} from '../src/gtm/native-triggers.js';
import type { TriggerCondition, TriggerConfig } from '../src/gtm/types.js';

function cond(type: string, arg0: string, arg1: string): TriggerCondition {
  return {
    type,
    parameter: [
      { type: 'template', key: 'arg0', value: arg0 },
      { type: 'template', key: 'arg1', value: arg1 },
    ],
  };
}

const CLICK_FILTER = [cond('cssSelector', '{{Click Element}}', 'button[data-cta="comprar"]')];

describe('normalizeTriggerType', () => {
  it('lleva los nativos al valor de la API y deja el resto como viene', () => {
    expect(normalizeTriggerType('LINK_CLICK')).toBe('linkClick');
    expect(normalizeTriggerType('Form Submission')).toBe('formSubmission');
    expect(normalizeTriggerType('CLICK')).toBe('click');
    expect(normalizeTriggerType('ELEMENT_VISIBILITY')).toBe('elementVisibility');
    expect(normalizeTriggerType('PAGEVIEW')).toBe('PAGEVIEW');
    expect(normalizeTriggerType('CUSTOM_EVENT')).toBe('CUSTOM_EVENT');
  });
});

describe('completeListenerTrigger', () => {
  const wait = { type: 'boolean', value: 'true' };
  it('completa «Habilitar cuando» si falta y respeta el que ya había', () => {
    expect(completeListenerTrigger({ type: 'linkClick', waitForTags: wait }).autoEventFilter).toBe(
      ALL_PAGES_AUTO_EVENT_FILTER
    );
    const own = [cond('contains', '{{Page Path}}', '/planes')];
    expect(
      completeListenerTrigger({ type: 'formSubmission', checkValidation: wait, autoEventFilter: own }).autoEventFilter
    ).toBe(own);
  });

  it('no toca lo que no espera y rechaza la espera en otro tipo', () => {
    const plain = { type: 'linkClick', waitForTags: { type: 'boolean', value: 'false' } };
    expect(completeListenerTrigger(plain)).toBe(plain);
    expect(() => completeListenerTrigger({ type: 'click', waitForTags: wait })).toThrow(/clic en enlaces/);
  });
});

describe('triggerConfigToPayload por tipo', () => {
  it('click (todos los elementos) con selector CSS', () => {
    const payload = triggerConfigToPayload({ name: 'Clic CTA', type: 'CLICK', filter: CLICK_FILTER });
    expect(payload).toEqual({ name: 'Clic CTA', type: 'click', filter: CLICK_FILTER });
  });

  it('linkClick con espera y validación: autoEventFilter por defecto en todas las páginas', () => {
    const payload = triggerConfigToPayload({
      name: 'Enlace',
      type: 'linkClick',
      filter: [cond('contains', '{{Click URL}}', '/registro')],
      waitForTags: true,
      waitForTagsTimeoutMs: 2000,
      checkValidation: true,
    });
    expect(payload).toMatchObject({
      type: 'linkClick',
      autoEventFilter: ALL_PAGES_AUTO_EVENT_FILTER,
      waitForTags: { type: 'boolean', value: 'true' },
      waitForTagsTimeout: { type: 'template', value: '2000' },
      checkValidation: { type: 'boolean', value: 'true' },
    });
  });

  it('formSubmission respeta el autoEventFilter que llega', () => {
    const enableWhen = [cond('contains', '{{Page Path}}', '/contacto')];
    const payload = triggerConfigToPayload({
      name: 'Formulario',
      type: 'formSubmission',
      filter: [cond('equals', '{{Form ID}}', 'contacto')],
      autoEventFilter: enableWhen,
      checkValidation: true,
    });
    expect(payload.autoEventFilter).toEqual(enableWhen);
    expect(payload.waitForTags).toBeUndefined();
  });

  it('elementVisibility arma sus parámetros', () => {
    const payload = triggerConfigToPayload({
      name: 'Banner visible',
      type: 'elementVisibility',
      elementVisibility: {
        selectorType: 'css',
        selector: '.promo-banner',
        firingFrequency: 'oncePerElement',
        minPercentVisible: 60,
      },
    });
    expect(payload.type).toBe('elementVisibility');
    expect(payload.parameter).toEqual(
      expect.arrayContaining([
        { type: 'template', key: 'selectorType', value: 'CSS' },
        { type: 'template', key: 'elementSelector', value: '.promo-banner' },
        { type: 'template', key: 'firingFrequency', value: 'ONCE_PER_ELEMENT' },
        { type: 'template', key: 'onScreenRatio', value: '60' },
      ])
    );
  });

  it('elementVisibility por id usa elementId', () => {
    const payload = triggerConfigToPayload({
      name: 'Footer',
      type: 'elementVisibility',
      elementVisibility: { selectorType: 'id', selector: 'footer-main' },
    });
    expect(payload.parameter).toContainEqual({ type: 'template', key: 'elementId', value: 'footer-main' });
  });

  it('scrollDepth con porcentajes ordenados', () => {
    const payload = triggerConfigToPayload({
      name: 'Scroll',
      type: 'SCROLL_DEPTH',
      scrollDepth: { verticalPercentages: [75, 25, 50] },
    });
    expect(payload.type).toBe('scrollDepth');
    expect(payload.parameter).toContainEqual({ type: 'template', key: 'verticalThresholdsPercent', value: '25,50,75' });
    expect(payload.parameter).toContainEqual({ type: 'template', key: 'verticalThresholdUnits', value: 'PERCENT' });
  });

  it('timer con intervalo, límite, evento y habilitación por defecto', () => {
    const payload = triggerConfigToPayload({ name: '30 s', type: 'timer', timer: { intervalMs: 30000, limit: 1 } });
    expect(payload).toMatchObject({
      type: 'timer',
      interval: { type: 'template', value: '30000' },
      limit: { type: 'template', value: '1' },
      eventName: { type: 'template', value: 'gtm.timer' },
      autoEventFilter: ALL_PAGES_AUTO_EVENT_FILTER,
    });
  });

  it('historyChange y vista de página con ruta', () => {
    expect(triggerConfigToPayload({ name: 'SPA', type: 'HISTORY_CHANGE' }).type).toBe('historyChange');
    const pageFilter = [cond('equals', '{{Page Path}}', '/gracias')];
    expect(triggerConfigToPayload({ name: 'Gracias', type: 'PAGEVIEW', filter: pageFilter })).toEqual({
      name: 'Gracias',
      type: 'PAGEVIEW',
      filter: pageFilter,
    });
  });

  it('un parche parcial solo trae lo que llega', () => {
    expect(triggerConfigToPayload({ filter: CLICK_FILTER })).toEqual({ filter: CLICK_FILTER });
  });
});

describe('assertValidTriggerConfig', () => {
  const valid: TriggerConfig = { name: 'Clic', type: 'click', filter: CLICK_FILTER };

  it('acepta una config válida', () => {
    expect(() => assertValidTriggerConfig(valid, 'create')).not.toThrow();
  });

  it.each([
    ['selector vacío', { ...valid, filter: [cond('cssSelector', '{{Click Element}}', '  ')] }, /vacío/],
    ['selector con HTML', { ...valid, filter: [cond('cssSelector', '{{Click Element}}', '<script>')] }, /caracteres/],
    ['selector con salto de línea', { ...valid, filter: [cond('cssSelector', '{{Click Element}}', 'a\nb')] }, /saltos/],
    [
      'selector demasiado largo',
      { ...valid, filter: [cond('cssSelector', '{{Click Element}}', 'a'.repeat(501))] },
      /largo/,
    ],
    ['tipo de condición inventado', { ...valid, filter: [cond('matches RegEx', '{{Page URL}}', '.*')] }, /no existe/],
    ['arg0 sin llaves', { ...valid, filter: [cond('equals', 'Page Path', '/')] }, /arg0/],
    ['regex inválida', { ...valid, filter: [cond('matchRegex', '{{Page URL}}', '(')] }, /expresión regular/],
    ['autoEventFilter en un click', { ...valid, autoEventFilter: CLICK_FILTER }, /autoEventFilter/],
    ['waitForTags en un click', { ...valid, waitForTags: true }, /linkClick y formSubmission/],
    ['timeout fuera de rango', { name: 'x', type: 'linkClick', waitForTagsTimeoutMs: 50 }, /waitForTagsTimeoutMs/],
    ['timer sin config', { name: 'x', type: 'timer' }, /timer.intervalMs/],
    ['timer con límite inválido', { name: 'x', type: 'timer', timer: { intervalMs: 1000, limit: 0 } }, /timer.limit/],
    ['visibilidad sin config', { name: 'x', type: 'elementVisibility' }, /elementVisibility/],
    [
      'visibilidad con id inválido',
      { name: 'x', type: 'elementVisibility', elementVisibility: { selectorType: 'id', selector: '#a b' } },
      /id de elemento/,
    ],
    [
      'scroll repetido',
      { name: 'x', type: 'scrollDepth', scrollDepth: { verticalPercentages: [50, 50] } },
      /verticalPercentages/,
    ],
    ['scroll en otro tipo', { ...valid, scrollDepth: { verticalPercentages: [50] } }, /scrollDepth solo aplica/],
  ] as Array<[string, Partial<TriggerConfig>, RegExp]>)('rechaza %s', (_name, config, message) => {
    expect(() => assertValidTriggerConfig(config, 'create')).toThrow(message);
  });

  it('en una edición sin cambio de tipo no exige los campos del tipo', () => {
    expect(() => assertValidTriggerConfig({ name: 'nuevo nombre' }, 'update')).not.toThrow();
  });

  it('assertSafeCssSelector admite combinadores y atributos', () => {
    expect(() => assertSafeCssSelector('form#contacto > button[type="submit"]:not(.disabled)')).not.toThrow();
  });
});

describe('variables integradas', () => {
  it('resuelve nombre o tipo, y descarta lo que no está en la lista cerrada', () => {
    expect(resolveBuiltInVariableType('Click Text')).toBe('clickText');
    expect(resolveBuiltInVariableType('{{Form ID}}')).toBe('formId');
    expect(resolveBuiltInVariableType('scrollDepthThreshold')).toBe('scrollDepthThreshold');
    expect(resolveBuiltInVariableType('DataLayer - price')).toBeNull();
  });

  it('extrae las integradas que usan las condiciones', () => {
    const names = referencedVariableNames([
      ...CLICK_FILTER,
      cond('equals', '{{Page Path}}', '/'),
      cond('equals', '{{DataLayer - x}}', 'y'),
    ]);
    expect(builtInTypesForNames(names)).toEqual(['clickElement', 'pagePath']);
  });
});
