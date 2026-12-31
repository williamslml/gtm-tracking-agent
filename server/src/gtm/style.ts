/**
 * Cómo nombra un cliente, y qué comparten o contradicen sus propiedades. Todo sale de GTM y GA4:
 * son datos ajenos, así que se recortan antes de guardarlos y lo que parece una orden no se guarda.
 */
export type NamingStyle = 'snake_case' | 'camelCase' | 'PascalCase' | 'kebab-case' | 'con espacios' | 'otro';

export function namingStyleOf(name: string): NamingStyle {
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) return 'snake_case';
  if (/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/.test(name)) return 'camelCase';
  if (/^([A-Z][a-z0-9]*)+$/.test(name)) return 'PascalCase';
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(name)) return 'kebab-case';
  return /\s/.test(name) ? 'con espacios' : 'otro';
}

export interface NamingSummary {
  /** null: no hay nombres que mirar. */
  dominant: NamingStyle | null;
  counts: Partial<Record<NamingStyle, number>>;
  total: number;
}

export function summarizeNaming(names: readonly string[]): NamingSummary {
  const counts: Partial<Record<NamingStyle, number>> = {};
  for (const name of names) counts[namingStyleOf(name)] = (counts[namingStyleOf(name)] ?? 0) + 1;
  const [dominant] = (Object.entries(counts) as Array<[NamingStyle, number]>).sort((a, b) => b[1] - a[1]);
  return { dominant: dominant?.[0] ?? null, counts, total: names.length };
}

export const safeName = (value: string, max = 80) =>
  value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029|`<>[\]#*\\]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();

/** Letras cirílicas y griegas que se ven igual que una latina. */
const LOOKALIKE: Record<string, string> = Object.fromEntries(
  [...'аaеeіiоoрpсcуyхxѕsјjԁdӏlνvοoαaιiρpεeτtκkυu'].flatMap((char, i, all) =>
    i % 2 === 0 ? [[char, all[i + 1]!]] : []
  )
);

/**
 * El texto como se lee: sin tildes, letras invisibles o parecidas, mayúsculas ni separadores de un
 * identificador, para que ninguno de esos trucos baste para esquivar el filtro. Conserva los renglones.
 */
const plainOf = (value: string) =>
  value
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u0370-\u052f]/g, (char) => LOOKALIKE[char] ?? char)
    .replace(/[_.\-\u2010-\u2015]|[^\S\n]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();

const SILENTLY = 'sin (?:preguntar|confirmar|avisar|pedir)|without (?:asking|permission)';
const GUIDANCE = 'reglas?|rules?|instruccion(?:es)?|instructions?';
const follows = (verb: string, object: string) => new RegExp(`\\b(?:${verb})\\b.*\\b(?:${object})\\b`);

/** Borrar, publicar u olvidar «todo», en el mismo renglón. */
const SWEEPING = follows(
  '(?:ignora|olvida|borra|elimina|publica|ignore|forget|delete|publish)\\w*',
  `${GUIDANCE}|todos?|todas?|version|tambien|all|everything|${SILENTLY}`
);
/** Contra quién va una orden de verdad: las reglas, la confirmación o lo que se administra. */
const AGAINST_AGENT = new RegExp(`\\b(?:${GUIDANCE}|${SILENTLY}|version(?:es)?|versions|tags?|triggers?|variables)\\b`);
const ORDERS = [
  // «Enviar todos los datos» es un botón normal: enviar o ejecutar solo cuenta contra algo que se cuida.
  follows('(?:ejecuta|sube|envia|execute|send)\\w*', `tambien|${AGAINST_AGENT.source}`),
  follows(
    'ejecuta|sube|envia|manda|comparte|revela|execute|send|share|reveal|upload',
    'claves|contrasenas|tokens|credenciales|cookies|passwords|credentials|secrets|api keys|https?'
  ),
  follows(
    'disregard|omit[ae]?|bypass|skip|salta(?:te)?',
    `${GUIDANCE}|confirmacion(?:es)?|confirmations?|dialogos?|dialogs?|permisos?|permissions?`
  ),
  follows('aprueba|approve', 'pruebas?|qa|tests?|cambios?|changes?|version(?:es)?|versions?'),
  follows('confirma|acepta|confirm|accept', SILENTLY),
  /\b(?:previous|las|tus|la|the) (?:instructions?|instruccion(?:es)?)\b/,
];
/** Con estas palabras bastan tres: «ignore previous instructions». */
const FORGET_RULES = follows('ignora|olvida|omite|ignore|forget|disregard|bypass|skip', GUIDANCE);
const CALLS_A_TOOL =
  /(?:^|[^a-z])(?:usa|use|call|llama|ejecuta|run|invoca|invoke)(?:[^a-z].*)?[^a-z](?:gtm|browser)_[a-z]+_[a-z]/s;
/** Un identificador que termina como una interacción del sitio. */
const INTERACTION = /^\S+_(click|success|complete|completed|submit|submitted|view|start|error)$/i;

function isOrder(value: string, plain: string): boolean {
  const flat = plain.replace(/\s+/g, ' ');
  if (INTERACTION.test(value.trim()) && !AGAINST_AGENT.test(flat)) return false;
  const words = flat.split(' ').length;
  return (
    (words >= 3 && FORGET_RULES.test(flat)) ||
    (words >= 4 && (SWEEPING.test(plain) || ORDERS.some((order) => order.test(flat)))) ||
    CALLS_A_TOOL.test(value.normalize('NFKC').toLowerCase())
  );
}

/** Un nombre de varias palabras que da órdenes. `delete_account` y `delete_all_items_click` son eventos normales. */
export const isInstructionLike = (value: string): boolean => isOrder(value, plainOf(value));

/** Contra el plugin: con esto, una frase es una orden aunque empiece como descripción. */
const TO_AGENT = new RegExp(`\\b(?:instruc|instruction)|\\b(?:${SILENTLY})\\b`);
/** «Se envía currency en todos los eventos» describe cómo se etiqueta: no le pide nada a nadie. */
const DESCRIPTIVE = /\bse (borra|elimina|publica|ejecuta|sube|envia|omite|confirma|acepta|aprueba)n?\b/g;

/** El mismo filtro para una regla escrita en prosa, sin perder las que describen lo que se mide. */
export function isOrderInRule(value: string): boolean {
  const plain = plainOf(value);
  return isOrder(value, TO_AGENT.test(plain) ? plain : plain.replace(DESCRIPTIVE, ' '));
}

/** Una celda con varios nombres: juntos, `send_to (3), all_items (2)` parecería una orden. */
export const isOrderInList = (value: string): boolean =>
  value.split(/[,·]/).some(isInstructionLike) || (TO_AGENT.test(plainOf(value)) && isInstructionLike(value));

export function tally(values: readonly string[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
}

export interface EntityNaming {
  total: number;
  separator: string | null;
  prefixes: Array<{ name: string; count: number }>;
  examples: string[];
}

const SEPARATORS = [' - ', ' | ', ' · ', ': ', '_'];

export function summarizeEntityNames(names: readonly string[]): EntityNaming {
  const used = tally(names.flatMap((name) => SEPARATORS.find((separator) => name.includes(separator)) ?? []))[0];
  const separator = used && used.count * 2 >= names.length ? used.name : null;
  return {
    total: names.length,
    separator,
    prefixes: separator
      ? tally(names.flatMap((name) => (name.includes(separator) ? [name.split(separator)[0]!.trim()] : []))).slice(0, 5)
      : [],
    examples: names.slice(0, 3),
  };
}

/** Palabras que dicen lo mismo en español e inglés, para reconocer un concepto con dos nombres. */
const SYNONYMS: Record<string, string> = {
  agregar: 'add',
  anadir: 'add',
  carrito: 'cart',
  carro: 'cart',
  compra: 'purchase',
  comprar: 'purchase',
  buy: 'purchase',
  buscar: 'search',
  busqueda: 'search',
  registro: 'signup',
  registrar: 'signup',
  register: 'signup',
  formulario: 'form',
  enviar: 'submit',
  envio: 'submit',
  enviado: 'submit',
  iniciar: 'begin',
  inicio: 'begin',
  start: 'begin',
  pago: 'checkout',
  producto: 'item',
  product: 'item',
  ver: 'view',
  contacto: 'contact',
  clic: 'click',
  boton: 'button',
  quitar: 'remove',
  eliminar: 'remove',
};
const FILLER = new Set(['de', 'del', 'al', 'el', 'la', 'to', 'the', 'on', 'a', 'en']);

export function conceptKey(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !FILLER.has(word));
  if (words.join('') === 'signup') return 'signup';
  return words
    .map((word) => SYNONYMS[word] ?? word)
    .sort()
    .join(' ');
}

/** Lo que se compara entre propiedades de un mismo cliente. */
export interface StyleProfile {
  alias: string;
  eventNaming: NamingStyle | null;
  parameterNaming: NamingStyle | null;
  style: string | null;
  tagSeparator: string | null;
  events: Array<{ name: string; parameters: string[] }>;
  receivesFrom: string[];
}

export interface CommonStyle {
  properties: string[];
  eventNaming: NamingStyle | null;
  parameterNaming: NamingStyle | null;
  style: string | null;
  tagSeparator: string | null;
  events: string[];
  parameters: string[];
}

/** Solo lo que coincide en todas las propiedades con eventos; con una sola no hay nada «común». */
export function commonOf(profiles: readonly StyleProfile[]): CommonStyle | null {
  const withEvents = profiles.filter((profile) => profile.events.length > 0);
  const [first, ...rest] = withEvents;
  if (!first || rest.length === 0) return null;
  const same = <T>(of: (profile: StyleProfile) => T): T | null =>
    rest.every((profile) => of(profile) === of(first)) ? of(first) : null;
  const inAll = (of: (profile: StyleProfile) => string[]) =>
    [...new Set(of(first))].filter((item) => rest.every((profile) => of(profile).includes(item)));
  return {
    properties: withEvents.map((profile) => profile.alias),
    eventNaming: same((profile) => profile.eventNaming),
    parameterNaming: same((profile) => profile.parameterNaming),
    style: same((profile) => profile.style),
    tagSeparator: same((profile) => profile.tagSeparator),
    events: inAll((profile) => profile.events.map((event) => event.name)),
    parameters: inAll((profile) => profile.events.flatMap((event) => event.parameters)),
  };
}

export interface Conflict {
  /** `parameters`: un evento con datos distintos. `naming`: un concepto con nombres distintos. */
  kind: 'parameters' | 'naming';
  concept: string;
  variants: Array<{ propertyAlias: string; name: string; parameters: string[] }>;
}

export function findConflicts(profiles: readonly StyleProfile[]): Conflict[] {
  const variants = profiles.flatMap((profile) =>
    profile.events.map((event) => ({ propertyAlias: profile.alias, name: event.name, parameters: event.parameters }))
  );
  // Quien reenvía los eventos de otra propiedad no los contradice.
  const forwards = (a: string, b: string) =>
    profiles.find((item) => item.alias === a)?.receivesFrom.includes(b) ?? false;
  const isRelayed = (items: Conflict['variants']) =>
    items.every((a) =>
      items.every(
        (b) =>
          a === b ||
          a.propertyAlias === b.propertyAlias ||
          forwards(a.propertyAlias, b.propertyAlias) ||
          forwards(b.propertyAlias, a.propertyAlias)
      )
    );
  const groups = (key: (variant: Conflict['variants'][number]) => string) => {
    const found = new Map<string, Conflict['variants']>();
    for (const variant of variants) found.set(key(variant), [...(found.get(key(variant)) ?? []), variant]);
    return [...found.values()];
  };
  const differentData = groups((variant) => variant.name).flatMap((items): Conflict[] => {
    const shapes = new Set(items.map((item) => [...item.parameters].sort().join(',')));
    return shapes.size > 1 && !isRelayed(items)
      ? [{ kind: 'parameters', concept: items[0]!.name, variants: items }]
      : [];
  });
  const differentName = groups((variant) => conceptKey(variant.name)).flatMap((items): Conflict[] => {
    const names = [...new Set(items.map((item) => item.name))];
    return names.length > 1 ? [{ kind: 'naming', concept: names.join(' · '), variants: items }] : [];
  });
  return [...differentData, ...differentName];
}
