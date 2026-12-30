/** Lo que dicen el catálogo y los requerimientos sobre un evento, en palabras simples. */
import { templatePath } from '../browser/endpoint-shape.js';
import type { SimulationRule } from '../browser/simulation-types.js';
import { isPersonalName } from '../gtm/personal-data.js';
import { isInstructionLike } from '../gtm/style.js';
import { canonicalTriggerType } from '../gtm/tagging-style.js';
import { cleanForReport } from '../lib/redact.js';
import { cleanAddress, cleanValue } from '../qa/clean-value.js';
import type { ParameterValues } from '../store/state.js';

const OPERATORS: Record<string, string> = {
  equals: 'es',
  contains: 'contiene',
  startsWith: 'empieza con',
  endsWith: 'termina en',
  matchRegex: 'cumple',
  cssSelector: 'coincide con',
  greater: 'es mayor que',
  greaterOrEquals: 'es mayor o igual que',
  less: 'es menor que',
  lessOrEquals: 'es menor o igual que',
};

const MOMENTS: Record<string, string> = {
  consentinit: 'Al empezar la página, antes que lo demás',
  init: 'Al empezar la página',
  pageview: 'Al cargar la página',
  domready: 'Cuando la página termina de armarse',
  windowloaded: 'Cuando la página termina de cargar',
  click: 'Al hacer clic',
  linkclick: 'Al hacer clic en un enlace',
  formsubmission: 'Al enviar un formulario',
  historychange: 'Al cambiar de página sin recargarla',
  elementvisibility: 'Cuando un elemento se ve en pantalla',
  scrolldepth: 'Al desplazarse por la página',
  timer: 'Al pasar un tiempo',
  youtubevideo: 'Al usar un video de YouTube',
  jserror: 'Cuando la página tiene un error',
  triggergroup: 'Cuando ocurren varias condiciones',
};

/** Los eventos del SDK se activan por lo que dice su configuración; el trigger de GTM solo los registra. */
const SDK_MOMENTS: Record<string, string> = {
  clic: MOMENTS.click!,
  'envío de formulario': MOMENTS.formsubmission!,
  'vista de página': MOMENTS.pageview!,
  'elemento visible': MOMENTS.elementvisibility!,
  desplazamiento: MOMENTS.scrolldepth!,
  temporizador: MOMENTS.timer!,
};

const SUBJECTS: Record<string, string> = {
  '{{Page Path}}': 'la ruta',
  '{{Page URL}}': 'la dirección',
  '{{Page Hostname}}': 'el dominio',
  '{{Click Text}}': 'el texto del elemento',
  '{{Click Element}}': 'el elemento',
  '{{Click URL}}': 'el enlace',
  '{{Click ID}}': 'el ID del elemento',
  '{{Click Classes}}': 'las clases del elemento',
  '{{Form ID}}': 'el ID del formulario',
  '{{Form Classes}}': 'las clases del formulario',
  '{{_event}}': 'el aviso del sitio',
};

interface Condition {
  type?: string;
  parameter?: Array<{ key?: string; value?: string }>;
}

interface TriggerWords {
  triggerName: string;
  triggerType: string | null;
  triggerConditionDetail: string | null;
  detection?: string | null;
}

/** Cuándo se activa, sin nombres de GTM. Con varios triggers, todos: basta uno. */
export function momentOf({
  otherTriggers = [],
  ...trigger
}: TriggerWords & { otherTriggers?: TriggerWords[] }): string {
  // Un evento del SDK se activa por su configuración; sus triggers solo lo registran.
  const isSdkEvent = trigger.detection && trigger.detection !== 'sin dato';
  return [...new Set([trigger, ...(isSdkEvent ? [] : otherTriggers)].map(momentOfTrigger))]
    .map((moment, i) => (i === 0 ? moment : moment.replace(/^(Al|Cuando) /, (word) => word.toLowerCase())))
    .join('; o ');
}

function momentOfTrigger(trigger: TriggerWords): string {
  const type = canonicalTriggerType(trigger.triggerType);
  const detail = trigger.triggerConditionDetail
    ? (JSON.parse(trigger.triggerConditionDetail) as Condition[] | Record<string, Condition[]>)
    : [];
  let conditions = (Array.isArray(detail) ? detail : Object.values(detail).flat()).map(
    ({ type: operator = '', parameter = [] }) => {
      const value = (key: string) => parameter.find((item) => item.key === key)?.value ?? '';
      return { subject: value('arg0'), operator, value: value('arg1'), negate: value('negate') === 'true' };
    }
  );
  let moment = MOMENTS[type] ?? '';
  if (type === 'customevent') {
    const main = conditions.find((item) => item.subject === '{{_event}}' && item.operator === 'equals' && !item.negate);
    if (main) {
      moment = `Cuando el sitio avisa «${main.value}»`;
      conditions = conditions.filter((item) => item !== main);
    } else moment = 'Cuando el sitio avisa un evento';
  }
  if (!moment)
    moment = trigger.triggerName === 'sin trigger asociado' ? 'Sin un momento definido' : trigger.triggerName;
  const { detection } = trigger;
  if (detection && detection !== 'sin dato') moment = SDK_MOMENTS[detection] ?? `Al detectar ${detection}`;
  const rest = conditions.map(
    (item) =>
      `${SUBJECTS[item.subject] ?? `«${item.subject.replace(/[{}]/g, '')}»`} ${item.negate ? 'no ' : ''}${OPERATORS[item.operator] ?? item.operator} «${item.value}»`
  );
  return rest.length > 0 ? `${moment}, si ${rest.join(' y ')}` : moment;
}

/** Lo codificado (`ana%40example.com`) se juzga por lo que dice. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Una ruta sin lo que identifica a alguien: sin consulta, fragmento ni parámetros, y con los identificadores ocultos. */
export function cleanRoute(route: string): string {
  let path = route;
  try {
    path = new URL(route).pathname;
  } catch {
    path = route.split(/[?#]/)[0]!;
  }
  const plain = decoded(path)
    .split(/[?#]/)[0]!
    .replace(/;[^/]*/g, '')
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ');
  return templatePath(cleanForReport(plain).replaceAll('[correo]', ':id'));
}

const OUTCOMES: Record<SimulationRule['outcome'], string> = {
  success: 'responde con éxito',
  error: 'responde con error',
  rejected: 'rechaza el pedido',
  slow: 'tarda en responder',
  offline: 'no tiene conexión',
  empty: 'responde sin datos',
  custom: 'responde de una forma concreta',
};

export const endpointOf = ({ method, path }: SimulationRule): string =>
  `${method ? `${method.toUpperCase()} ` : ''}${cleanRoute(path)}`;

export const responseOf = (rule: SimulationRule): string =>
  `${endpointOf(rule)} ${OUTCOMES[rule.outcome]}${rule.status ? ` (estado ${rule.status})` : ''}`;

const MAX_VALUE = 200;

/** Una dirección con la ruta limpia. Si su consulta lleva algo oculto, sin ella. */
function safeAddress(url: string): string {
  const query = /\?.*$/s.exec(cleanAddress(url))?.[0] ?? '';
  const origin = /^https?:\/\/[^/?#]*/i.exec(url)![0].replace(/\/\/.*@/, '//');
  return `${origin}${cleanRoute(url)}${query.includes('[') ? '' : query}`;
}

/** `/gracias?dni=…` se limpia como la dirección completa a la que lleva. */
const BASE = 'https://sitio.invalid';
const isRoute = (value: string) => /^\/(?!\/)\S*$/.test(value);

/** Lo que se puede escribir de un valor: sin credenciales, correos ni textos que parezcan órdenes. */
function safeValue(name: string, value: string): string | null {
  const text = value.trim();
  const clean = String(
    /^https?:\/\//i.test(text)
      ? safeAddress(text)
      : isRoute(text)
        ? safeAddress(`${BASE}${text}`).slice(BASE.length)
        : cleanValue(name, decoded(value))
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_VALUE);
  return clean && !/\[(correo|oculto)\]/.test(clean) && !isInstructionLike(clean) ? clean : null;
}

export { isPersonalName };

export const UNCONFIRMED = 'sin confirmar';
export const PERSONAL_VALUES = 'dato personal, no se anota';

export function valuesText(name: string, { values, coverage }: ParameterValues): string {
  if (isPersonalName(name)) return PERSONAL_VALUES;
  const list = [...new Set(values.flatMap((value) => safeValue(name, String(value)) ?? []))].join(', ');
  if (!list) return UNCONFIRMED;
  if (coverage === 'all') return list;
  return coverage === 'examples' ? `ejemplos: ${list}` : `${UNCONFIRMED}: ${list}`;
}
