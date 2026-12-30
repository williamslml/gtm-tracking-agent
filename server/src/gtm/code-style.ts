/**
 * Cómo arma sus scripts un contenedor: HTML personalizado y variables de JavaScript. El código es
 * ajeno: solo se lee como texto, nunca se ejecuta, y lo que parezca una orden no se sigue. Lo que sale
 * de aquí va a notas compartidas. Los fragmentos son una línea del código, sin comentarios, correos,
 * credenciales ni números largos; a los nombres se les quitan credenciales y datos personales.
 */
import { parse } from 'acorn';
import type { tagmanager_v2 } from 'googleapis';
import { references } from '../catalog/config-fingerprint.js';
import { hideEmails } from '../lib/email.js';
import { redactSecrets } from '../lib/redact.js';
import { isInstructionLike, safeName } from './style.js';
import { canonicalTriggerType, isSdkInstallTag } from './tagging-style.js';

const MAX_SCRIPTS = 300;
const MAX_CHARS = 40_000;
const MAX_FRAGMENT = 120;

export interface PlatformCall {
  platform: string;
  event: string;
  /** Solo los nombres de los datos, nunca sus valores. */
  data: string[];
}

export interface ScriptProfile {
  propertyAlias: string;
  id: string;
  name: string;
  kind: 'HTML personalizado' | 'Variable de JavaScript';
  reads: string[];
  transforms: string[];
  sends: string[];
  /** Librerías y píxeles: host y ruta, sin parámetros. */
  loads: string[];
  optimizes: string[];
  /** Malas costumbres: se anotan para no copiarlas. */
  avoid: string[];
  organizes: string[];
  calls: PlatformCall[];
  /** Eventos que empuja a la capa de datos. */
  pushes: string[];
  /** Cuántos tags y variables lo usan (solo variables). */
  usedBy: number;
  /** Cuántos scripts tienen este mismo código. */
  copies: number;
  /** Una línea corta y sin comentarios por patrón, si el código se pudo leer como JavaScript. */
  fragments: Record<string, string>;
}

/** Quita de un texto ajeno credenciales, correos y cadenas que parecen claves. */
const hideKeys = (text: string): string =>
  hideEmails(redactSecrets(text))
    .replace(/\b(?:sk|pk|rk|ghp|xox[abp])[-_][A-Za-z0-9_-]{10,}/g, '[oculto]')
    .replace(/\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{20,}\b/g, '[oculto]');

/** Lo mismo y, además, los números largos. */
export const scrub = (text: string): string => hideKeys(text).replace(/\d{6,}/g, '[número]');

/** Nombre ajeno que se va a guardar: saneado, y vacío si da órdenes. */
export const cleanName = (value: string, max = 80): string =>
  isInstructionLike(value) ? '' : safeName(scrub(value), max);

interface Source {
  /** Sin comentarios. */
  code: string;
  /** null: no se pudo leer como JavaScript, así que no se muestran fragmentos. */
  lines: string[] | null;
  /** Comentarios y textos literales, para saber si alguno da órdenes. */
  texts: string[];
}

/** `{{Variable}}` no es JavaScript: se cambia por un identificador del mismo largo para poder leerlo. */
const withoutReferences = (code: string) =>
  code.replace(/\{\{[^{}\n]{1,120}\}\}/g, (match) => `_${'v'.repeat(match.length - 1)}`);

function readSource(code: string, isExpression: boolean): Source {
  const wrapped = isExpression ? `(${code}\n)` : code;
  const readable = withoutReferences(wrapped);
  const comments: Array<[number, number]> = [];
  const texts: string[] = [];
  try {
    parse(readable, {
      ecmaVersion: 'latest',
      allowReturnOutsideFunction: true,
      onComment: (_block, text, start, end) => {
        comments.push([start, end]);
        texts.push(text);
      },
      onToken: (token) => {
        if (token.type.label !== 'string' && token.type.label !== 'template') return;
        const { value } = token as { value?: unknown };
        if (typeof value === 'string') texts.push(value);
      },
    });
  } catch {
    const plain = wrapped.replace(/\/\*[\s\S]*?\*\/|(?<![:'"])\/\/[^\n]*/g, ' ');
    return { code: plain, lines: null, texts: [wrapped] };
  }
  const blank = (text: string) => text.replace(/[^\n]/g, ' ');
  let plain = wrapped;
  for (const [start, end] of comments)
    plain = plain.slice(0, start) + blank(plain.slice(start, end)) + plain.slice(end);
  return { code: plain, lines: plain.split('\n'), texts };
}

interface Criterion {
  group: 'reads' | 'transforms' | 'sends' | 'optimizes' | 'avoid' | 'organizes';
  label: string;
  pattern: RegExp;
  /** Si además se cumple esto, no cuenta. */
  unless?: RegExp;
  fragment?: boolean;
}

const GUARD =
  /if\s*\(\s*!?\s*window(?:\.|\[['"])[\w$]*(?:['"]\])?(?:\.[\w$]+)?\s*(?:\)|&&|\|\|)|window\.[\w$]+\s*=\s*window\.[\w$]+\s*\|\||window\.__[\w$]+\s*=|\bonce\s*:\s*(?:true|!0)|\.dataset\.[\w$]+\s*=|getElementById\([^)]*\)\s*\)\s*(?:return|\{)/;

/** Qué se mira en un script y por qué: de dónde lee, cómo transforma, cómo envía y cómo se cuida. */
const CRITERIA: readonly Criterion[] = [
  { group: 'reads', label: 'variables de GTM', pattern: /\{\{[^{}]+\}\}/ },
  {
    group: 'reads',
    label: 'la capa de datos ya cargada',
    pattern: /\bdataLayer\b(?!\s*\.\s*push|\s*=\s*(?:window\.)?dataLayer\s*\|\|)|google_tag_manager/,
  },
  {
    group: 'reads',
    label: 'el elemento de la página',
    pattern: /querySelector|getElement(?:s)?By|\.closest\(|getAttribute|\.dataset\b|innerText|textContent/,
  },
  { group: 'reads', label: 'la dirección de la página', pattern: /\blocation\.|URLSearchParams|document\.referrer/ },
  { group: 'reads', label: 'cookies', pattern: /document\.cookie/ },
  { group: 'reads', label: 'almacenamiento del navegador', pattern: /\b(?:local|session)Storage\b/ },
  {
    group: 'reads',
    label: 'las respuestas de red del sitio',
    pattern: /XMLHttpRequest\.prototype|window\.fetch\s*=|\.prototype\.(?:open|send)\s*=/,
  },
  { group: 'transforms', label: 'pasa a minúsculas', pattern: /toLowerCase\(/ },
  { group: 'transforms', label: 'pasa a mayúsculas', pattern: /toUpperCase\(/ },
  { group: 'transforms', label: 'recorta espacios', pattern: /\.trim\(\)/ },
  { group: 'transforms', label: 'quita tildes o normaliza', pattern: /\.normalize\(/ },
  { group: 'transforms', label: 'reemplaza partes del texto', pattern: /\.replace(?:All)?\(/ },
  { group: 'transforms', label: 'corta o separa textos', pattern: /\.(?:split|slice|substring|substr)\(/ },
  { group: 'transforms', label: 'convierte a número', pattern: /parseFloat\(|parseInt\(|Number\(|toFixed\(/ },
  { group: 'transforms', label: 'lee o arma JSON', pattern: /JSON\.(?:parse|stringify)/ },
  { group: 'transforms', label: 'cifra o resume datos (hash)', pattern: /crypto\.subtle|sha-?256|\bmd5\b/i },
  {
    group: 'sends',
    label: 'empuja a la capa de datos',
    pattern: /dataLayer\s*(?:\|\|\s*\[\s*\])?\s*\)?\s*\.push\(/,
    fragment: true,
  },
  { group: 'sends', label: 'llama a gtag', pattern: /\bgtag\(\s*['"]event['"]/, fragment: true },
  {
    group: 'sends',
    label: 'llama a la función de un píxel',
    pattern: /\b(?:fbq|ttq\.\w+|lintrk|twq|clarity)\(|uetq\.push\(/,
    fragment: true,
  },
  {
    group: 'sends',
    label: 'envía por su cuenta a un servidor',
    pattern: /sendBeacon\(|\bfetch\(\s*['"`_]|new XMLHttpRequest|new Image\b/,
  },
  {
    group: 'optimizes',
    label: 'carga asíncrona o diferida',
    pattern: /\.(?:async|defer)\s*=\s*(?:true|!0|1)\b|<script[^>]*\s(?:async|defer)\b/i,
  },
  {
    group: 'optimizes',
    label: 'carga bajo demanda',
    pattern: /IntersectionObserver|requestIdleCallback|addEventListener\([\s\S]{0,300}?createElement\(\s*['"]script/,
  },
  { group: 'optimizes', label: 'evita cargar o registrar dos veces', pattern: GUARD, fragment: true },
  {
    group: 'optimizes',
    label: 'delegación de eventos en el documento',
    pattern:
      /(?:document(?:\.body|\.documentElement)?|window)\.addEventListener\(\s*['"](?:click|submit|change|mousedown|keydown)/,
    fragment: true,
  },
  {
    group: 'optimizes',
    label: 'espera con límite o limpieza',
    pattern: /clear(?:Interval|Timeout)\(|setTimeout\(/,
    fragment: true,
  },
  {
    group: 'optimizes',
    label: 'observa cambios de la página y se desconecta',
    pattern: /MutationObserver[\s\S]*\.disconnect\(/,
    fragment: true,
  },
  { group: 'optimizes', label: 'espera a que la página esté lista', pattern: /DOMContentLoaded|document\.readyState/ },
  { group: 'optimizes', label: 'revisa el consentimiento', pattern: /consent|OptanonActiveGroups|Cookiebot/i },
  { group: 'avoid', label: 'escribe con document.write', pattern: /document\.write(?:ln)?\(/ },
  {
    group: 'avoid',
    label: 'ejecuta texto como código',
    pattern: /\beval\(|new Function\(|set(?:Timeout|Interval)\(\s*['"]/,
  },
  {
    group: 'avoid',
    label: 'repite con setInterval sin detenerlo',
    pattern: /setInterval\(/,
    unless: /clearInterval\(/,
  },
  {
    group: 'avoid',
    label: 'observa cambios y nunca se desconecta',
    pattern: /MutationObserver/,
    unless: /\.disconnect\(/,
  },
  { group: 'avoid', label: 'hace pedidos que frenan la página', pattern: /\.open\([^)]*,\s*(?:false|!1)\s*\)/ },
  { group: 'avoid', label: 'deja mensajes en la consola', pattern: /console\.log\(/ },
  { group: 'avoid', label: 'oculta los errores sin tratarlos', pattern: /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/ },
  {
    group: 'organizes',
    label: 'envuelve todo en una función que se llama sola',
    pattern: /\(\s*function\s*\([^)]*\)\s*\{|\(\s*\(\s*\)\s*=>/,
  },
  { group: 'organizes', label: 'protege con try y catch', pattern: /\btry\s*\{/ },
  { group: 'organizes', label: 'declara con var', pattern: /\bvar\s+[\w$]/ },
  { group: 'organizes', label: 'declara con const o let', pattern: /\b(?:const|let)\s+[\w$[{]/ },
  { group: 'organizes', label: 'usa funciones flecha', pattern: /=>/ },
];

const UNGUARDED = 'agrega un listener en cada disparo sin marca que lo evite';
const PAGE_ONLY = new Set(['pageview', 'domready', 'windowloaded', 'init', 'consentinit']);
const INTEGRATED = new Set(['2147479553', '2147479572', '2147479573']);

function address(value: string): string {
  const match = /^(?:https?:)?\/\/([^/?#\s'"]+)([^?#\s'"]*)/i.exec(value.trim());
  if (!match) return '';
  const path = match[2]!
    .split('/')
    .map((part) => (/^(?=.*\d)[\w-]{16,}$/.test(part) ? '…' : part))
    .join('/');
  return cleanName(`${match[1]!.replace(/^.*@/, '')}${path}`, 120);
}

/** Direcciones de scripts, imágenes e iframes, escritas en el HTML o asignadas desde el código. */
const loadsOf = (text: string): string[] => [
  ...new Set(
    [
      ...text.matchAll(/<(?:script|img|iframe)\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi),
      ...text.matchAll(/\.src\s*=\s*["'`]((?:https?:)?\/\/[^"'`]+)/g),
      // Los cargadores de fábrica pasan la dirección como argumento.
      ...text.matchAll(/["']((?:https?:)?\/\/[^"'\s]+\.js)(?:\?[^"']*)?["']/g),
    ].flatMap((match) => address(match[1]!) || [])
  ),
];

const keysOf = (body: string | undefined): string[] => [
  ...new Set(
    [...(body ?? '').matchAll(/["']?([A-Za-z_][\w]{0,39})["']?\s*:/g)].flatMap(
      (match) => cleanName(match[1]!, 40) || []
    )
  ),
];

const CALLS: ReadonlyArray<[string, RegExp]> = [
  [
    'Meta (Facebook) Pixel',
    /\bfbq\(\s*['"]track(?:Custom|Single|SingleCustom)?['"]\s*,\s*(?:['"]\d+['"]\s*,\s*)?['"]([^'"]{1,60})['"](?:\s*,\s*\{([^{}]*)\})?/g,
  ],
  ['TikTok Pixel', /\bttq\.track\(\s*['"]([^'"]{1,60})['"](?:\s*,\s*\{([^{}]*)\})?/g],
  ['Google Analytics 4', /\bgtag\(\s*['"]event['"]\s*,\s*['"]([^'"]{1,60})['"](?:\s*,\s*\{([^{}]*)\})?/g],
  ['Bing / Microsoft UET', /\buetq\.push\(\s*['"]event['"]\s*,\s*['"]([^'"]{1,60})['"](?:\s*,\s*\{([^{}]*)\})?/g],
  ['Microsoft Clarity', /\bclarity\(\s*['"]event['"]\s*,\s*['"]([^'"]{1,60})['"]/g],
];

function callsOf(code: string): PlatformCall[] {
  return CALLS.flatMap(([platform, pattern]) =>
    [...code.matchAll(pattern)].flatMap((match) => {
      const event = cleanName(match[1]!, 60);
      if (!event) return [];
      const isAds = platform === 'Google Analytics 4' && event === 'conversion' && /AW-\d/.test(match[2] ?? '');
      return [{ platform: isAds ? 'Google Ads' : platform, event, data: keysOf(match[2]) }];
    })
  );
}

const pushesOf = (code: string): string[] => [
  ...new Set(
    [
      ...code.matchAll(
        /dataLayer\s*(?:\|\|\s*\[\s*\])?\s*\)?\s*\.push\(\s*\{[\s\S]{0,400}?\bevent\b["']?\s*:\s*["']([^"']{1,60})["']/g
      ),
    ].map((match) => match[1]!)
  ),
];

const inlineScripts = (html: string): string[] =>
  [...html.matchAll(/<script\b(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((match) => match[1]!);

/** Eventos que un HTML personalizado empuja a la capa de datos, tal como están escritos. */
export function pushedEventsOf(tag: tagmanager_v2.Schema$Tag): string[] {
  const html = tag.type === 'html' ? (tag.parameter?.find((item) => item.key === 'html')?.value ?? '') : '';
  if (!html.includes('dataLayer')) return [];
  return inlineScripts(html).flatMap((code) => pushesOf(readSource(code, false).code));
}

function fragmentOf(lines: readonly string[] | null, pattern: RegExp): string | null {
  const line = lines?.find((item) => pattern.test(item))?.trim();
  if (!line) return null;
  // Con espacios o guiones sigue siendo un teléfono o un documento.
  const clean = hideKeys(line)
    .replace(/\d(?:[ -]?\d){6,}|\d{6,}/g, '[número]')
    .replace(/`/g, "'")
    .slice(0, MAX_FRAGMENT)
    .trim();
  return isInstructionLike(clean) ? null : clean;
}

const consentOf = (tag: tagmanager_v2.Schema$Tag): string | null => {
  if (tag.consentSettings?.consentStatus?.toLowerCase() !== 'needed') return null;
  const types = (tag.consentSettings.consentType?.list ?? []).flatMap((item) => cleanName(item.value ?? '', 40) || []);
  return `pide consentimiento: ${types.join(', ') || 'sin detalle'}`;
};

/** Orden y veces que corre: no está en el código sino en la configuración del tag. */
function configOf(tag: tagmanager_v2.Schema$Tag): string[] {
  return [
    tag.setupTag?.length ? 'corre después de otro tag' : null,
    tag.teardownTag?.length ? 'otro tag corre después' : null,
    tag.priority?.value && tag.priority.value !== '0' ? 'tiene prioridad de disparo' : null,
    tag.tagFiringOption === 'oncePerLoad' ? 'una vez por página' : null,
    consentOf(tag),
  ].filter((item): item is string => item !== null);
}

export interface ScriptAnalysis {
  scripts: ScriptProfile[];
  /** Scripts que no entraron, o que solo se leyeron en parte. */
  omitted: number;
  /** Scripts con un texto que parece una orden. */
  suspicious: number;
}

export function profileScripts(propertyAlias: string, version: tagmanager_v2.Schema$ContainerVersion): ScriptAnalysis {
  const uses = new Map<string, number>();
  for (const item of [...(version.tag ?? []), ...(version.variable ?? []), ...(version.trigger ?? [])]) {
    for (const name of new Set(references(item))) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  const triggerTypes = new Map(
    (version.trigger ?? []).map((trigger) => [trigger.triggerId, canonicalTriggerType(trigger.type)])
  );
  const valueOf = (item: tagmanager_v2.Schema$Tag | tagmanager_v2.Schema$Variable, key: string) =>
    item.parameter?.find((parameter) => parameter.key === key)?.value ?? '';

  const found = [
    ...(version.tag ?? [])
      .filter((tag) => tag.type === 'html' && tag.paused !== true && !isSdkInstallTag(tag))
      .map((tag) => ({ tag, variable: null, id: tag.tagId ?? '', name: tag.name ?? '', raw: valueOf(tag, 'html') })),
    ...(version.variable ?? [])
      .filter((variable) => variable.type === 'jsm')
      .map((variable) => ({
        tag: null,
        variable,
        id: variable.variableId ?? '',
        name: variable.name ?? '',
        raw: valueOf(variable, 'javascript'),
      })),
  ];
  let omitted = Math.max(found.length - MAX_SCRIPTS, 0);
  let suspicious = 0;
  const same = new Map<string, number>();

  const scripts = found.slice(0, MAX_SCRIPTS).map(({ tag, variable, id, name, raw }) => {
    if (raw.length > MAX_CHARS) omitted += 1;
    const text = raw.slice(0, MAX_CHARS);
    const inline = tag ? inlineScripts(text) : [text];
    const sources = inline.filter((code) => code.trim()).map((code) => readSource(code, !tag));
    if (sources.some((source) => source.texts.some((item) => isInstructionLike(item.replace(/\s+/g, ' ')))))
      suspicious += 1;
    const code = sources.map((source) => source.code).join('\n');
    const lines = sources.every((source) => source.lines) ? sources.flatMap((source) => source.lines!) : null;
    const markup = tag
      ? text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<script\b(?![^>]*\ssrc\s*=)[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
      : '';
    const searched = `${markup}\n${code}`;
    const profile: ScriptProfile = {
      propertyAlias,
      id,
      name: cleanName(name) || '(nombre oculto)',
      kind: tag ? 'HTML personalizado' : 'Variable de JavaScript',
      reads: [],
      transforms: [],
      sends: [],
      loads: loadsOf(searched),
      optimizes: [],
      avoid: [],
      organizes: [],
      calls: callsOf(code),
      pushes: [...new Set(pushesOf(code).flatMap((event) => cleanName(event, 60) || []))],
      usedBy: variable ? (uses.get(variable.name ?? '') ?? 0) : 0,
      copies: 1,
      fragments: {},
    };
    for (const criterion of CRITERIA) {
      if (!criterion.pattern.test(searched) || criterion.unless?.test(searched)) continue;
      profile[criterion.group].push(criterion.label);
      const fragment = criterion.fragment ? fragmentOf(lines, criterion.pattern) : null;
      if (fragment) profile.fragments[criterion.label] = fragment;
    }
    if (tag) {
      profile.optimizes.push(...configOf(tag));
      // Un trigger que puede repetirse vuelve a correr el script y suma otro listener.
      const repeats = (tag.firingTriggerId ?? []).some(
        (item) => !INTEGRATED.has(item) && !PAGE_ONLY.has(triggerTypes.get(item) ?? '')
      );
      if (repeats && tag.tagFiringOption !== 'oncePerLoad' && /addEventListener\(/.test(code) && !GUARD.test(code))
        profile.avoid.push(UNGUARDED);
    }
    const key = searched.replace(/\s+/g, '');
    same.set(key, (same.get(key) ?? 0) + 1);
    return { profile, key };
  });
  return { scripts: scripts.map(({ profile, key }) => ({ ...profile, copies: same.get(key)! })), omitted, suspicious };
}

export interface Pattern {
  aspect: string;
  pattern: string;
  count: number;
  /** Una línea de uno de los scripts, si ayuda a imitarlo. */
  example?: string;
}

const ASPECTS = {
  reads: 'Lee',
  transforms: 'Transforma',
  sends: 'Envía',
  optimizes: 'Cuida',
  organizes: 'Organiza',
  avoid: 'No copiar',
} as const;

/** Lo que se repite en los scripts del cliente, por aspecto y de lo más común a lo menos. */
export function summarizePatterns(scripts: readonly ScriptProfile[]): Pattern[] {
  const rows = new Map<string, Pattern>();
  for (const script of scripts) {
    for (const [group, aspect] of Object.entries(ASPECTS) as Array<[keyof typeof ASPECTS, string]>) {
      for (const label of new Set(script[group])) {
        const row = rows.get(`${aspect}\n${label}`) ?? { aspect, pattern: label, count: 0 };
        row.count += 1;
        row.example ??= script.fragments[label];
        rows.set(`${aspect}\n${label}`, row);
      }
    }
  }
  const order = Object.values(ASPECTS) as string[];
  return [...rows.values()].sort((a, b) => order.indexOf(a.aspect) - order.indexOf(b.aspect) || b.count - a.count);
}
