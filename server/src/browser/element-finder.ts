/**
 * Coincidencia de un elemento con una descripción en palabras, para `browser_find_element`. Separada de
 * Playwright para poder probarla sin navegador.
 *
 * Nunca adivina: un solo candidato que cumpla TODAS sus palabras contra la descripción es `exactMatch`;
 * un empate o una coincidencia parcial queda en `similarMatches` para pedir confirmación.
 */
import { levenshteinDistance } from '../lib/similarity.js';
import type { CollectedElement, ElementPosition, PatternMatch } from './types.js';

const STOPWORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'de',
  'del',
  'que',
  'en',
  'con',
  'y',
  'o',
  'al',
  'se',
  'su',
  'boton',
  'botón',
  'link',
  'enlace',
]);

/**
 * Cuantificadores ("trackea TODOS los productos") — son la señal de que el
 * usuario está describiendo un patrón repetido (ver findPatternMatches), no
 * palabras a matchear contra el nombre del componente en sí.
 */
const QUANTIFIER_WORDS = new Set(['todos', 'todas', 'cada', 'cualquiera', 'cualquier']);

/** Palabras de ubicación en alto nivel que el usuario suele dar ("está en el header") — bonus de score si coincide con la posición calculada del candidato (ver computePosition). */
const POSITION_KEYWORDS: Record<string, ElementPosition> = {
  header: 'header',
  encabezado: 'header',
  arriba: 'header',
  top: 'header',
  menu: 'header',
  menú: 'header',
  nav: 'header',
  navbar: 'header',
  footer: 'footer',
  pie: 'footer',
  abajo: 'footer',
  bottom: 'footer',
  izquierda: 'left',
  left: 'left',
  derecha: 'right',
  right: 'right',
  centro: 'center',
  medio: 'center',
  center: 'center',
};

/** Unicode property escape para marcas combinantes (acentos) tras normalizar a NFD — más legible/portable que un rango hexadecimal manual. */
const COMBINING_MARKS = /\p{Mn}/gu;

function stripAccents(value: string): string {
  return value.normalize('NFD').replace(COMBINING_MARKS, '');
}

function tokenize(value: string): string[] {
  return stripAccents(value.toLowerCase())
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Match exacto siempre; para palabras de 4+ caracteres, también matchea por
 * prefijo (cubre singular/plural en español — "producto"/"productos" — sin
 * necesitar un stemmer); para palabras de 3+, tolera distancia de edición
 * chica (typos) — mismo umbral relativo que `isSimilarName` en lib/similarity.ts.
 */
function wordsMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  if (a.length < 3 || b.length < 3) return false;
  const threshold = Math.max(1, Math.floor(Math.min(a.length, b.length) * 0.25));
  return levenshteinDistance(a, b) <= threshold;
}

/**
 * Primer tercio de la pantalla = header, último tercio de la página = footer; si no, la columna. Es una
 * aproximación, solo para distinguir entre parecidos.
 */
export function computePosition(
  boundingBox: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number; pageHeight?: number }
): ElementPosition {
  if (!boundingBox || viewport.width <= 0 || viewport.height <= 0) return 'unknown';

  const centerX = boundingBox.x + boundingBox.width / 2;
  const centerY = boundingBox.y + boundingBox.height / 2;

  if (centerY <= viewport.height / 3) return 'header';
  if (centerY >= Math.max(viewport.pageHeight ?? 0, viewport.height) - viewport.height / 3) return 'footer';
  if (centerX <= viewport.width / 3) return 'left';
  if (centerX >= (viewport.width * 2) / 3) return 'right';
  return 'center';
}

type Kind = CollectedElement['kind'];

/** Palabras con las que la persona nombra el tipo de elemento. Manda la primera que aparezca. */
const KIND_WORDS: Record<string, readonly Kind[]> = {
  boton: ['button', 'link'],
  button: ['button', 'link'],
  enlace: ['link', 'button'],
  link: ['link', 'button'],
  campo: ['field', 'select'],
  input: ['field'],
  caja: ['field'],
  buscador: ['field'],
  desplegable: ['select'],
  selector: ['select'],
  select: ['select'],
  dropdown: ['select'],
  combo: ['select'],
  casilla: ['checkbox'],
  checkbox: ['checkbox'],
  interruptor: ['checkbox'],
  formulario: ['form'],
  form: ['form'],
};

/** Sitios en inglés descritos en español. Solo sirve para nombres técnicos, nunca para dar por bueno un texto. */
const SYNONYMS: ReadonlyArray<readonly string[]> = [
  ['buscador', 'buscar', 'busqueda', 'search', 'query'],
  ['correo', 'email', 'mail'],
  ['contrasena', 'clave', 'password'],
  ['nombre', 'name'],
  ['usuario', 'user', 'username'],
  ['telefono', 'celular', 'phone', 'tel'],
  ['mensaje', 'comentario', 'message', 'comment', 'textarea'],
  ['tarjeta', 'ficha', 'card'],
  ['ingresar', 'entrar', 'login', 'signin'],
  ['comprar', 'buy', 'purchase'],
  ['carrito', 'cart', 'basket'],
  ['menu', 'nav', 'navegacion', 'header', 'encabezado'],
  ['pie', 'footer'],
  ['contacto', 'contact'],
  ['pais', 'country'],
  ['ciudad', 'city'],
  ['cantidad', 'quantity', 'qty'],
];

const FILLER = new Set([
  'para',
  'por',
  'dice',
  'este',
  'esta',
  'ese',
  'esa',
  'donde',
  'lista',
  'pagina',
  'sitio',
  'texto',
  'escribir',
  'elegir',
]);

interface Request {
  words: string[];
  /** Las que describen el elemento, sin su tipo, su ubicación ni palabras de relleno. */
  content: string[];
  kinds: readonly Kind[] | null;
  positions: Set<ElementPosition>;
}

function readDescription(description: string): Request {
  const all = tokenize(description);
  const kindWord = all.find((word) => word in KIND_WORDS);
  const words = all.filter((word) => !STOPWORDS.has(word) && !QUANTIFIER_WORDS.has(word));
  const positions = new Set(
    words
      .map((word) => POSITION_KEYWORDS[word])
      .filter((position): position is ElementPosition => position !== undefined)
  );
  const content = words.filter(
    (word) =>
      (word === 'buscador' || !(word in KIND_WORDS)) && !POSITION_KEYWORDS[word] && !FILLER.has(word) && word.length > 1
  );
  return { words, content, kinds: kindWord ? KIND_WORDS[kindWord]! : null, positions };
}

const namesMatch = (a: string, b: string): boolean =>
  wordsMatch(a, b) ||
  SYNONYMS.some((group) => group.some((word) => wordsMatch(word, a)) && group.some((word) => wordsMatch(word, b)));

/** `userEmail`, `user_email` y `user-email` son dos palabras. */
const nameWords = (value: string): string[] =>
  tokenize(value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ')).filter((word) => word.length > 1);

export interface MatchableElement {
  visibleText: string;
  position: ElementPosition;
  kind?: Kind;
  hints?: string;
  isInsideSharedHost?: boolean;
}

/**
 * Nunca adivina. `exactMatch` exige que un solo elemento cumpla: que todo su texto esté en la descripción o,
 * en un campo, una lista, una casilla o un formulario, que sus nombres cubran lo que se pidió. Con un empate
 * o una coincidencia parcial todo queda en `similarMatches`, hasta 8.
 */
export function matchElementsByDescription<T extends MatchableElement>(
  elements: T[],
  description: string
): { exactMatch: T | null; similarMatches: T[] } {
  const request = readDescription(description);
  // Sin un tipo pedido, un campo o un formulario no compite con el botón del mismo nombre.
  const isAsked = ({ kind }: T) =>
    !kind || (request.kinds ? request.kinds.includes(kind) : kind !== 'form' && kind !== 'field');

  const scored = elements.filter(isAsked).map((element) => {
    const text = tokenize(element.visibleText).filter((word) => !STOPWORDS.has(word) && word.length > 1);
    const isClickable = !element.kind || element.kind === 'button' || element.kind === 'link';
    const matched = text.filter((word) => request.words.some((asked) => wordsMatch(word, asked))).length;
    const names = [...text, ...nameWords(element.hints ?? '')];
    const covered = request.content.filter((asked) => names.some((name) => namesMatch(name, asked))).length;

    const byText = text.length > 0 ? matched / text.length : 0;
    const byName = request.content.length > 0 ? covered / request.content.length : 0;
    const isFull = isClickable ? text.length > 0 && matched === text.length : covered === request.content.length;
    let score = isClickable
      ? Math.max(byText, byName * 0.6)
      : Math.max(byText, byName, request.content.length === 0 ? 1 : 0.1);
    if (score > 0 && request.positions.has(element.position)) score += 0.15;
    return { element, score, isFull, matched };
  });

  const found = scored
    .filter((entry) => entry.score > 0)
    .sort((a, b) => Number(b.isFull) - Number(a.isFull) || b.score - a.score);
  const full = found.filter((entry) => entry.isFull);
  // «Add to cart» cubre más de lo pedido que «Cart»: no es un empate.
  const longest = Math.max(0, ...full.map((entry) => entry.matched));
  const best = full.filter((entry) => entry.matched === longest);
  const exact = best.length === 1 && !best[0]!.element.isInsideSharedHost ? best[0]! : null;
  return {
    exactMatch: exact?.element ?? null,
    similarMatches: found
      .filter((entry) => entry !== exact)
      .slice(0, 8)
      .map((entry) => entry.element),
  };
}

/**
 * Componente repetido: «todos los productos» se reconoce por el nombre del componente (`product-card`) y
 * «los botones Agregar» por el texto que comparten. Un grupo de uno solo no es un patrón.
 */
export function findPatternMatches(
  elements: CollectedElement[],
  viewport: { width: number; height: number; pageHeight?: number },
  description: string
): PatternMatch[] {
  const request = readDescription(description);
  const groups = new Map<string, { name: string; instances: number; items: CollectedElement[] }>();
  for (const element of elements) {
    if (request.kinds && !request.kinds.includes(element.kind)) continue;
    for (const { name, selector, instances } of element.components) {
      const group = groups.get(selector) ?? { name, instances, items: [] };
      group.items.push(element);
      groups.set(selector, group);
    }
  }

  const hasAskedText = ({ visibleText }: CollectedElement) => {
    const text = tokenize(visibleText).filter((word) => !STOPWORDS.has(word) && word.length > 1);
    return text.length > 0 && text.every((word) => request.words.some((asked) => wordsMatch(word, asked)));
  };

  const scored = [...groups].flatMap(([selector, { name, instances, items }]) => {
    if (items.length < 2) return [];
    const names = nameWords(name);
    const byName =
      names.length > 0
        ? names.filter((word) => request.words.some((asked) => namesMatch(word, asked))).length / names.length
        : 0;
    const sameText = items.filter(hasAskedText).length;
    // Un selector que además atrapa otros elementos vale menos que uno que solo toma los pedidos.
    const byText = sameText >= 2 ? sameText / Math.max(instances, items.length) : 0;
    if (byName === 0 && byText === 0) return [];
    const position = positionOf(items[0]!, viewport);
    const score = byName + byText * 2 + (request.positions.has(position) ? 0.15 : 0);
    return [{ selector, items, position, instances: Math.max(instances, items.length), sameText, score }];
  });
  scored.sort(
    (a, b) =>
      b.score - a.score || b.sameText - a.sameText || b.instances - a.instances || a.selector.length - b.selector.length
  );

  const seen = new Set<string>();
  return scored
    .filter(({ items }) => {
      const key = items.map((item) => item.index).join();
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .slice(0, 5)
    .map(({ selector, items, position, instances }) => ({
      selector,
      instanceCount: instances,
      sampleTexts: items
        .map((item) => item.visibleText)
        .filter(Boolean)
        .slice(0, 3),
      position,
    }));
}

export function positionOf(
  element: CollectedElement,
  viewport: { width: number; height: number; pageHeight?: number }
): ElementPosition {
  return element.landmark ?? computePosition(element.boundingBox, viewport);
}
