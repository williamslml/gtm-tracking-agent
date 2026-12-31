/**
 * Qué acción mide un evento del SDK, según la configuración escrita en su tag. El trigger de GTM solo
 * la registra. La configuración es texto ajeno que se lee sin ejecutar: lo que no está escrito tal
 * cual queda como «sin dato».
 */
import { isInstructionLike, safeName } from './style.js';
import { scrub } from './code-style.js';
import type { tagmanager_v2 } from 'googleapis';
import { UNREADABLE, readSdkEvents, type SdkConfig } from './tagging-style.js';

export const plain = (value: string) => (isInstructionLike(value) ? '(oculto)' : safeName(scrub(value), 100));

/**
 * Un selector, una ruta o un valor de condición tal como está escrito: `#`, `[`, `]`, `>` y `|` son
 * parte de él. Sin saltos de línea no sale de su celda, y sin `<` ni acentos graves no abre HTML ni código.
 */
export function exact(value: string): string {
  if (isInstructionLike(value)) return '(oculto)';
  const clean = scrub(value)
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029<`]+/gu, ' ')
    .trim();
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}

const NO_DATA = 'sin dato';
const ALIASES: Record<string, string> = {
  submit: 'form-submit',
  'history-change': 'page-view',
  xhr: 'http-request',
  fetch: 'http-request',
};

/** Cómo se llama cada trigger del SDK, y cómo se dice su acción sobre `lo que mira`. */
const SIGNALS: Record<string, { label: string; action: string; target?: (config: SdkConfig) => unknown }> = {
  click: { label: 'clic', action: 'clic en' },
  'form-submit': { label: 'envío de formulario', action: 'envío del formulario' },
  change: { label: 'cambio de un campo', action: 'cambio en' },
  pointerdown: { label: 'presión', action: 'presión sobre' },
  'element-visible': { label: 'elemento visible', action: 'elemento visible' },
  focusin: { label: 'foco', action: 'foco en' },
  focusout: { label: 'pérdida del foco', action: 'pérdida del foco en' },
  input: { label: 'escritura', action: 'escritura en' },
  keydown: { label: 'tecla', action: 'tecla en' },
  mouseover: { label: 'puntero encima', action: 'puntero sobre' },
  copy: { label: 'copia', action: 'copia en' },
  paste: { label: 'pegado', action: 'pegado en' },
  'element-removed': { label: 'elemento quitado', action: 'sale de la página' },
  'attribute-change': { label: 'cambio de atributo', action: 'cambia un atributo de' },
  'text-change': { label: 'cambio de texto', action: 'cambia el texto de' },
  'visible-time': { label: 'tiempo a la vista', action: 'tiempo a la vista de' },
  'page-view': { label: 'vista de página', action: 'vista de página', target: () => null },
  'http-request': {
    label: 'pedido de red',
    action: 'pedido de red a',
    target: (config) => fieldOf(config.xhrConfig, 'endpoint', 'cualquier dirección'),
  },
  postmessage: {
    label: 'mensaje de ventana',
    action: 'mensaje',
    target: (config) => fieldOf(config.postMessageConfig, 'messageType'),
  },
  'storage-change': {
    label: 'cambio de dato guardado',
    action: 'cambio del dato guardado',
    target: (config) => fieldOf(config.storageChangeConfig, 'key'),
  },
  'scroll-depth': {
    label: 'desplazamiento',
    action: 'desplazamiento hasta el',
    target: (config) => numberOf(fieldOf(config.scrollConfig, 'percent'), (value) => `${value} %`),
  },
  'page-leave': { label: 'salida de la página', action: 'salida de la página', target: () => null },
  timer: {
    label: 'temporizador',
    action: 'tiempo en la página:',
    target: (config) => numberOf(fieldOf(config.timerConfig, 'ms'), duration),
  },
};

const isObject = (value: unknown): value is SdkConfig =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown) => (typeof value === 'string' && value ? exact(value) || NO_DATA : NO_DATA);
/** Un nombre de evento se sanea como en el resto del mapa. */
const nameOf = (value: unknown) => (typeof value === 'string' && value ? plain(value) || NO_DATA : NO_DATA);
const fieldOf = (value: unknown, key: string, absent?: string): unknown =>
  value === undefined ? (absent ?? UNREADABLE) : isObject(value) ? (value[key] ?? absent ?? UNREADABLE) : UNREADABLE;
const numberOf = (value: unknown, format: (value: number) => string) =>
  typeof value === 'number' ? format(value) : NO_DATA;
function duration(ms: number): string {
  const [size, unit] = (
    [
      [86_400_000, 'días'],
      [3_600_000, 'h'],
      [60_000, 'min'],
      [1000, 's'],
    ] as const
  ).find(([size]) => ms >= size && ms % size === 0) ?? [1, 'ms'];
  return `${ms / size} ${unit}`;
}
const listOf = (value: unknown) =>
  Array.isArray(value) && value.length > 0 ? value.slice(0, 5).map(textOf).join(' o ') : NO_DATA;
const PATHS: Record<string, string> = {
  exact: 'en la ruta',
  contains: 'en rutas que contienen',
  regex: 'en rutas que coinciden con',
};

/** Dónde vale: la sección y las rutas. Sin `matchType`, el SDK acepta cualquier página. */
function placeOf(filters: unknown): { place: string; unreadable: boolean } {
  if (filters === undefined) return { place: '', unreadable: false };
  if (!isObject(filters)) return { place: '', unreadable: true };
  const parts: string[] = [];
  const { sectionFilter: section, pageFilter: page } = filters;
  if (section !== undefined && !(isObject(section) && !section.enabled))
    parts.push(`dentro de ${isObject(section) ? listOf(section.selectors) : NO_DATA}`);
  if (page !== undefined && !(isObject(page) && !page.enabled)) {
    if (!isObject(page)) parts.push(`en una ruta ${NO_DATA}`);
    else if (page.matchType !== undefined)
      parts.push(
        typeof page.matchType === 'string' && PATHS[page.matchType]
          ? `${PATHS[page.matchType]} ${listOf(page.paths)}`
          : `en una ruta ${NO_DATA}`
      );
  }
  return { place: parts.join(' '), unreadable: false };
}

interface Signal {
  action: string;
  label: string;
}

/** Una señal: un trigger con lo que mira y dónde. Los filtros del evento valen si no trae los suyos. */
function signalOf(own: unknown, event: SdkConfig): Signal {
  if (!isObject(own) || typeof own.trigger !== 'string') return { action: NO_DATA, label: NO_DATA };
  const kind = ALIASES[own.trigger] ?? own.trigger;
  const signal = Object.hasOwn(SIGNALS, kind) ? SIGNALS[kind]! : null;
  if (!signal) return { action: NO_DATA, label: NO_DATA };
  const config = { ...event, ...Object.fromEntries(Object.entries(own).filter(([, value]) => value !== undefined)) };
  const target = signal.target ? signal.target(config) : (config.selector ?? UNREADABLE);
  const extra = [
    own.selectorText === undefined ? '' : `con el texto «${textOf(own.selectorText)}»`,
    own.selectorHref === undefined ? '' : `con el enlace ${textOf(own.selectorHref)}`,
  ]
    .filter(Boolean)
    .join(' o ');
  const { place, unreadable } = placeOf(config.filters);
  const conditions = config.when === undefined ? '' : ', con condiciones';
  const action = [signal.action, target === null ? '' : textOf(target), extra, place].filter(Boolean).join(' ');
  return { action: `${action}${unreadable ? '; filtros sin dato' : ''}${conditions}`, label: signal.label };
}

const MAX_SIGNALS = 10;

export function describeSdkAction(config: SdkConfig | null): { action: string; detection: string } {
  const unknown = { action: NO_DATA, detection: NO_DATA };
  if (!config) return unknown;
  const mode = config.multiTriggerMode;
  if (mode === UNREADABLE || config.triggers === UNREADABLE || config.steps === UNREADABLE) return unknown;
  const several =
    mode !== undefined && mode !== 'single' && Array.isArray(config.triggers) && config.triggers.length > 0;
  const flow = !several && Array.isArray(config.steps) && config.steps.length > 0;
  const items = several ? (config.triggers as unknown[]) : flow ? (config.steps as unknown[]) : [config];
  const signals = items.slice(0, MAX_SIGNALS).map((item) => signalOf(item, config));
  if (signals.every((signal) => signal.action === NO_DATA)) return unknown;

  const ordered = flow || mode === 'sequence';
  const joiner = ordered ? ' → ' : mode === 'and' ? ' + ' : ' o ';
  const prefix =
    !several && !flow
      ? ''
      : ordered
        ? 'pasos en orden: '
        : mode === 'and'
          ? 'todos, en cualquier orden: '
          : mode === 'or'
            ? ''
            : `combinación ${NO_DATA}: `;
  let action = `${prefix}${signals.map((signal) => signal.action).join(joiner)}${items.length > MAX_SIGNALS ? ` y ${items.length - MAX_SIGNALS} más` : ''}`;
  if (flow && config.within !== undefined) action += `; en un plazo de ${numberOf(config.within, duration)}`;
  if (flow && config.otherwise !== undefined)
    action += `; si no termina, envía «${nameOf(isObject(config.otherwise) ? config.otherwise.name : UNREADABLE)}»`;
  return { action, detection: signals.map((signal) => signal.label).join(joiner) };
}

/** Lo que distingue a un evento de otro: cómo se llama, qué mira, dónde y sus valores fijos. El `id` no. */
const IDENTITY = [
  'name',
  'selector',
  'selectorText',
  'selectorHref',
  'filters',
  'when',
  'steps',
  'triggers',
  'multiTriggerMode',
  'xhrConfig',
  'postMessageConfig',
  'storageChangeConfig',
  'scrollConfig',
  'timerConfig',
];

/** El mismo objeto escrito en otro orden es el mismo. */
const sorted = (_key: string, value: unknown) => {
  if (value === UNREADABLE) throw new Error(NO_DATA);
  return isObject(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
};

function identityOf(config: SdkConfig): string | null {
  const parameters = config.parameters ?? [];
  if (!Array.isArray(parameters) || !parameters.every(isObject)) return null;
  const fixed = parameters.filter((item) => item.source === 'fixed' || item.source === UNREADABLE);
  const trigger = typeof config.trigger === 'string' ? (ALIASES[config.trigger] ?? config.trigger) : config.trigger;
  try {
    const values = fixed.map((item) => JSON.stringify([item.source, item.key, item.value], sorted)).sort();
    return JSON.stringify([trigger, ...IDENTITY.map((key) => config[key]), values], sorted);
  } catch {
    // Algo no está escrito tal cual: no se puede afirmar que sea el mismo.
    return null;
  }
}

/** Una clave por cada evento del SDK que registra el tag: dos tags con la misma lo miden dos veces. */
export const sdkEventKeys = (tag: tagmanager_v2.Schema$Tag): string[] =>
  readSdkEvents(tag).flatMap((event) => (event.config && identityOf(event.config)) || []);
