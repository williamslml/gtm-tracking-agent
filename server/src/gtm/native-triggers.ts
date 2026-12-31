/**
 * Triggers nativos de GTM y variables integradas (estilo de etiquetado `native`, ver gtm/tagging-style.ts).
 *
 * Puro: valida la configuración que manda el modelo y la traduce al recurso `Trigger` de la API v2. Todo
 * se valida ANTES de llamar a GTM, que guarda sin quejarse condiciones que después nunca disparan (un
 * selector vacío, una variable integrada sin habilitar).
 *
 * Lo que no se acepta del modelo a propósito:
 * - `uniqueTriggerId`: lo genera GTM para los listeners de Link Click, Form Submission y Timer; mandarlo a
 *   mano solo puede romper esa asociación.
 * - `parameter` crudo: los parámetros de Element Visibility y Scroll Depth se arman aquí desde campos con
 *   forma (`elementVisibility`, `scrollDepth`).
 * - Custom HTML: el estilo nativo no lo usa (ver `assertTagAllowedForTaggingStyles` en
 *   mcp/tools/gtm-tag-checks.ts).
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError } from '../lib/errors.js';
import type { TriggerCondition, TriggerConfig } from './types.js';

// ---------------------------------------------------------------------------
// Tipos de trigger
// ---------------------------------------------------------------------------

/**
 * Tipos nativos de interacción, con su valor en la API v2 (lowerCamel). Se aceptan también como los
 * escribe una exportación del contenedor (`LINK_CLICK`) o la interfaz (`Link Click`). Los demás tipos
 * (`PAGEVIEW`, `CUSTOM_EVENT`, `INIT`…) pasan tal cual.
 */
const NATIVE_TRIGGER_TYPES: Record<string, string> = {
  click: 'click',
  allelements: 'click',
  linkclick: 'linkClick',
  justlinks: 'linkClick',
  formsubmission: 'formSubmission',
  formsubmit: 'formSubmission',
  elementvisibility: 'elementVisibility',
  scrolldepth: 'scrollDepth',
  historychange: 'historyChange',
  timer: 'timer',
};

export function normalizeTriggerType(type: string): string {
  const key = type.replace(/[\s_-]/g, '').toLowerCase();
  return NATIVE_TRIGGER_TYPES[key] ?? type;
}

const LISTENER_TYPES = new Set(['linkClick', 'formSubmission']);
const AUTO_EVENT_FILTER_TYPES = new Set(['linkClick', 'formSubmission', 'timer']);

// ---------------------------------------------------------------------------
// Condiciones
// ---------------------------------------------------------------------------

/** `Condition.ConditionType` de la API v2. También lo usa scripts/generate-references.mjs. */
export const CONDITION_TYPES = new Set([
  'equals',
  'contains',
  'startsWith',
  'endsWith',
  'matchRegex',
  'urlMatches',
  'greater',
  'greaterOrEquals',
  'less',
  'lessOrEquals',
  'cssSelector',
]);

const MAX_CONDITION_VALUE = 1000;
const MAX_SELECTOR = 500;
const MAX_CONDITIONS = 20;

function invalid(message: string): never {
  throw new AppError('VALIDATION_ERROR', message);
}

/**
 * Selector CSS razonable: no vacío, de largo acotado, en una sola línea y
 * sin marcas que solo tienen sentido para inyectar HTML o variables. No
 * pretende validar la gramática CSS (eso lo hace el navegador al probarlo en
 * QA); evita lo que nunca es un selector.
 */
export function assertSafeCssSelector(selector: string, field = 'selector'): void {
  const trimmed = selector.trim();
  if (!trimmed) invalid(`El ${field} CSS está vacío. Usa el selector del elemento que encontraste en la página.`);
  if (trimmed.length > MAX_SELECTOR) invalid(`El ${field} CSS es demasiado largo (máximo ${MAX_SELECTOR} caracteres).`);
  if (/[\r\n]/.test(trimmed)) invalid(`El ${field} CSS no puede tener saltos de línea.`);
  if (/[<{}]|javascript:/i.test(trimmed)) {
    invalid(`El ${field} CSS tiene caracteres que no pertenecen a un selector ("<", "{", "}" o "javascript:").`);
  }
}

function conditionArgs(condition: TriggerCondition): { arg0?: string; arg1?: string } {
  const byKey = new Map(condition.parameter.map((parameter) => [parameter.key, parameter.value]));
  return { arg0: byKey.get('arg0'), arg1: byKey.get('arg1') };
}

function assertValidConditions(conditions: TriggerCondition[] | undefined, field: string): void {
  if (!conditions) return;
  if (conditions.length > MAX_CONDITIONS) invalid(`${field} admite como máximo ${MAX_CONDITIONS} condiciones.`);
  for (const condition of conditions) {
    if (!CONDITION_TYPES.has(condition.type)) {
      invalid(
        `${field}: el tipo de condición "${condition.type}" no existe en GTM. Usa uno de: ${[...CONDITION_TYPES].join(', ')}.`
      );
    }
    const { arg0, arg1 } = conditionArgs(condition);
    if (!arg0 || !/^\{\{[^{}]+\}\}$/.test(arg0)) {
      invalid(`${field}: arg0 tiene que ser una variable entre llaves, por ejemplo {{Click Element}} o {{Page Path}}.`);
    }
    if (arg1 === undefined) invalid(`${field}: falta arg1, el valor con el que se compara ${arg0}.`);
    if (arg1.length > MAX_CONDITION_VALUE)
      invalid(`${field}: el valor de la condición supera ${MAX_CONDITION_VALUE} caracteres.`);
    if (condition.type === 'cssSelector') assertSafeCssSelector(arg1, 'selector');
    if (condition.type === 'matchRegex') {
      try {
        new RegExp(arg1);
      } catch {
        invalid(`${field}: la expresión regular "${arg1}" no es válida.`);
      }
    }
  }
}

/** Nombres `{{...}}` que usan las condiciones (para habilitar las integradas que falten). */
export function referencedVariableNames(
  conditions: Array<TriggerCondition | tagmanager_v2.Schema$Condition> | undefined
): string[] {
  const names = new Set<string>();
  for (const condition of conditions ?? []) {
    for (const parameter of condition.parameter ?? []) {
      for (const match of (parameter.value ?? '').matchAll(/\{\{([^{}]+)\}\}/g)) names.add(match[1]);
    }
  }
  return [...names];
}

// ---------------------------------------------------------------------------
// Validación y traducción de la config
// ---------------------------------------------------------------------------

function boolParameter(value: boolean): tagmanager_v2.Schema$Parameter {
  return { type: 'boolean', value: value ? 'true' : 'false' };
}

function templateParameter(value: string | number, key?: string): tagmanager_v2.Schema$Parameter {
  return key ? { type: 'template', key, value: String(value) } : { type: 'template', value: String(value) };
}

/** «Habilitar cuando» por defecto: todas las páginas. GTM lo exige con espera o validación. */
export const ALL_PAGES_AUTO_EVENT_FILTER: TriggerCondition[] = [
  {
    type: 'matchRegex',
    parameter: [
      { type: 'template', key: 'arg0', value: '{{Page URL}}' },
      { type: 'template', key: 'arg1', value: '.*' },
    ],
  },
];

const FIRING_FREQUENCY: Record<string, string> = {
  once: 'ONCE',
  oncePerElement: 'ONCE_PER_ELEMENT',
  manyPerElement: 'MANY_PER_ELEMENT',
};

/**
 * Valida la config de un trigger. `mode: 'create'` (o un cambio de tipo en
 * una edición) exige además los campos obligatorios de su tipo; en una
 * edición sin cambio de tipo solo se valida lo que llega.
 */
export function assertValidTriggerConfig(config: Partial<TriggerConfig>, mode: 'create' | 'update'): void {
  const type = config.type ? normalizeTriggerType(config.type) : undefined;
  const requireTypeFields = mode === 'create' || type !== undefined;

  assertValidConditions(config.filter, 'filter');
  assertValidConditions(config.autoEventFilter, 'autoEventFilter');

  if (type !== undefined) {
    const usesListenerOptions =
      config.waitForTags !== undefined ||
      config.checkValidation !== undefined ||
      config.waitForTagsTimeoutMs !== undefined;
    if (usesListenerOptions && !LISTENER_TYPES.has(type)) {
      invalid(
        'waitForTags, waitForTagsTimeoutMs y checkValidation solo existen en triggers linkClick y formSubmission.'
      );
    }
    if (config.autoEventFilter && !AUTO_EVENT_FILTER_TYPES.has(type)) {
      invalid(
        'autoEventFilter solo existe en triggers linkClick, formSubmission y timer. En los demás, las condiciones van en filter.'
      );
    }
    if (config.timer && type !== 'timer') invalid('timer solo aplica a un trigger de tipo timer.');
    if (config.elementVisibility && type !== 'elementVisibility') {
      invalid('elementVisibility solo aplica a un trigger de tipo elementVisibility.');
    }
    if (config.scrollDepth && type !== 'scrollDepth')
      invalid('scrollDepth solo aplica a un trigger de tipo scrollDepth.');
    if (requireTypeFields) {
      if (type === 'timer' && !config.timer) invalid('Un trigger timer necesita timer.intervalMs y timer.limit.');
      if (type === 'elementVisibility' && !config.elementVisibility) {
        invalid('Un trigger elementVisibility necesita elementVisibility con el selector del elemento.');
      }
      if (type === 'scrollDepth' && !config.scrollDepth) {
        invalid('Un trigger scrollDepth necesita scrollDepth.verticalPercentages.');
      }
    }
  }

  if (config.waitForTagsTimeoutMs !== undefined) {
    const ms = config.waitForTagsTimeoutMs;
    if (!Number.isInteger(ms) || ms < 100 || ms > 10000)
      invalid('waitForTagsTimeoutMs tiene que ser un entero entre 100 y 10000.');
  }
  if (config.timer) {
    const { intervalMs, limit, eventName } = config.timer;
    if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 86_400_000) {
      invalid('timer.intervalMs tiene que ser un entero entre 100 y 86400000 (un día).');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      invalid('timer.limit tiene que ser un entero entre 1 y 1000.');
    if (eventName !== undefined && !/^[\w.-]{1,100}$/.test(eventName)) {
      invalid('timer.eventName solo admite letras, números, punto, guion y guion bajo (hasta 100 caracteres).');
    }
  }
  if (config.elementVisibility) {
    const { selectorType, selector, minPercentVisible } = config.elementVisibility;
    if (selectorType === 'css') assertSafeCssSelector(selector);
    else if (!/^[A-Za-z][\w:.-]{0,199}$/.test(selector.trim())) {
      invalid(
        'elementVisibility.selector tiene que ser un id de elemento válido (sin "#", letras, números, guion, punto o dos puntos).'
      );
    }
    if (
      minPercentVisible !== undefined &&
      (!Number.isInteger(minPercentVisible) || minPercentVisible < 1 || minPercentVisible > 100)
    ) {
      invalid('elementVisibility.minPercentVisible tiene que ser un entero entre 1 y 100.');
    }
  }
  if (config.scrollDepth) {
    const percentages = config.scrollDepth.verticalPercentages;
    const valid =
      percentages.length >= 1 &&
      percentages.length <= 20 &&
      new Set(percentages).size === percentages.length &&
      percentages.every((value) => Number.isInteger(value) && value >= 1 && value <= 100);
    if (!valid) invalid('scrollDepth.verticalPercentages tiene que tener entre 1 y 20 enteros distintos, de 1 a 100.');
  }
}

/**
 * Campos del recurso `Trigger` que salen de la config nativa. Solo incluye
 * los que la config trae (sirve igual para crear y para editar).
 */
export function nativeTriggerFields(config: Partial<TriggerConfig>): tagmanager_v2.Schema$Trigger {
  const type = config.type ? normalizeTriggerType(config.type) : undefined;
  const fields: tagmanager_v2.Schema$Trigger = {};
  if (type !== undefined) fields.type = type;

  const needsAutoEventFilter =
    type === 'timer' ||
    (type !== undefined && LISTENER_TYPES.has(type) && (config.waitForTags || config.checkValidation));
  if (config.autoEventFilter) fields.autoEventFilter = config.autoEventFilter;
  else if (needsAutoEventFilter) fields.autoEventFilter = ALL_PAGES_AUTO_EVENT_FILTER;

  if (config.waitForTags !== undefined) fields.waitForTags = boolParameter(config.waitForTags);
  if (config.waitForTagsTimeoutMs !== undefined)
    fields.waitForTagsTimeout = templateParameter(config.waitForTagsTimeoutMs);
  if (config.checkValidation !== undefined) fields.checkValidation = boolParameter(config.checkValidation);

  if (config.timer) {
    fields.interval = templateParameter(config.timer.intervalMs);
    fields.limit = templateParameter(config.timer.limit);
    fields.eventName = templateParameter(config.timer.eventName ?? 'gtm.timer');
  }
  if (config.elementVisibility) {
    const visibility = config.elementVisibility;
    fields.parameter = [
      templateParameter(visibility.selectorType === 'css' ? 'CSS' : 'ID', 'selectorType'),
      templateParameter(
        visibility.selector.trim(),
        visibility.selectorType === 'css' ? 'elementSelector' : 'elementId'
      ),
      templateParameter(FIRING_FREQUENCY[visibility.firingFrequency ?? 'once'], 'firingFrequency'),
      templateParameter(visibility.minPercentVisible ?? 50, 'onScreenRatio'),
      { type: 'boolean', key: 'useOnScreenDuration', value: 'false' },
      { type: 'boolean', key: 'useDomChangeListener', value: visibility.observeDomChanges ? 'true' : 'false' },
    ];
  }
  if (config.scrollDepth) {
    fields.parameter = [
      { type: 'boolean', key: 'verticalThresholdOn', value: 'true' },
      templateParameter('PERCENT', 'verticalThresholdUnits'),
      templateParameter(
        [...config.scrollDepth.verticalPercentages].sort((a, b) => a - b).join(','),
        'verticalThresholdsPercent'
      ),
      { type: 'boolean', key: 'horizontalThresholdOn', value: 'false' },
      templateParameter('WINDOW_LOAD', 'triggerStartOption'),
    ];
  }
  return fields;
}

const isOn = (parameter: tagmanager_v2.Schema$Parameter | undefined) => parameter?.value === 'true';

/**
 * El trigger entero que se va a guardar al editar. Una edición que no dice el tipo no se puede revisar antes:
 * la espera y la validación solo existen en enlaces y formularios, y ahí GTM exige «Habilitar cuando».
 */
export function completeListenerTrigger(trigger: tagmanager_v2.Schema$Trigger): tagmanager_v2.Schema$Trigger {
  if (!isOn(trigger.waitForTags) && !isOn(trigger.checkValidation)) return trigger;
  if (!LISTENER_TYPES.has(normalizeTriggerType(trigger.type ?? '')))
    invalid('Esperar a los tags o a la validación solo se puede en triggers de clic en enlaces y de formularios.');
  return trigger.autoEventFilter?.length ? trigger : { ...trigger, autoEventFilter: ALL_PAGES_AUTO_EVENT_FILTER };
}

/** Campos del recurso que dependen del tipo: se descartan al cambiar el tipo en una edición. */
export const TYPE_SPECIFIC_TRIGGER_FIELDS = [
  'customEventFilter',
  'autoEventFilter',
  'waitForTags',
  'waitForTagsTimeout',
  'checkValidation',
  'interval',
  'limit',
  'eventName',
  'parameter',
  'uniqueTriggerId',
] as const;

// ---------------------------------------------------------------------------
// Variables integradas
// ---------------------------------------------------------------------------

/**
 * Variables integradas que el estilo nativo necesita: nombre que se usa en
 * `{{...}}` → tipo de la API (`BuiltInVariable.type`). Lista cerrada a
 * propósito: lo que no está acá no se habilita desde GTM Tracking Agent.
 */
export const BUILT_IN_VARIABLES: Readonly<Record<string, string>> = {
  'Page URL': 'pageUrl',
  'Page Hostname': 'pageHostname',
  'Page Path': 'pagePath',
  Referrer: 'referrer',
  Event: 'event',
  'Click Element': 'clickElement',
  'Click Classes': 'clickClasses',
  'Click ID': 'clickId',
  'Click Target': 'clickTarget',
  'Click URL': 'clickUrl',
  'Click Text': 'clickText',
  'Form Element': 'formElement',
  'Form Classes': 'formClasses',
  'Form ID': 'formId',
  'Form Target': 'formTarget',
  'Form URL': 'formUrl',
  'Form Text': 'formText',
  'New History URL': 'newHistoryUrl',
  'Old History URL': 'oldHistoryUrl',
  'New History Fragment': 'newHistoryFragment',
  'Old History Fragment': 'oldHistoryFragment',
  'New History State': 'newHistoryState',
  'Old History State': 'oldHistoryState',
  'History Source': 'historySource',
  'Scroll Depth Threshold': 'scrollDepthThreshold',
  'Scroll Depth Units': 'scrollDepthUnits',
  'Scroll Direction': 'scrollDepthDirection',
  'Percent Visible': 'elementVisibilityRatio',
  'On-Screen Duration': 'elementVisibilityTime',
};

const BUILT_IN_BY_TYPE = new Map(Object.values(BUILT_IN_VARIABLES).map((type) => [type.toLowerCase(), type]));
const BUILT_IN_BY_NAME = new Map(Object.entries(BUILT_IN_VARIABLES).map(([name, type]) => [name.toLowerCase(), type]));

/** Tipo de la API para un nombre (`Click Text`) o un tipo (`clickText`); `null` si no es una integrada admitida. */
export function resolveBuiltInVariableType(input: string): string | null {
  const key = input
    .replace(/^\{\{|\}\}$/g, '')
    .trim()
    .toLowerCase();
  return BUILT_IN_BY_NAME.get(key) ?? BUILT_IN_BY_TYPE.get(key) ?? null;
}

/** Tipos de las integradas que se referencian en un conjunto de nombres `{{...}}` (ignora el resto). */
export function builtInTypesForNames(names: readonly string[]): string[] {
  return [...new Set(names.map(resolveBuiltInVariableType).filter((type): type is string => type !== null))];
}
