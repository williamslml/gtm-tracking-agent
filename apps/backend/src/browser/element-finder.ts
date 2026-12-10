/**
 * Matching de "encontrar un elemento por descripción en criollo" para
 * `browser_find_element` — separado de runner.ts (que hace el trabajo real
 * con Playwright) para poder testear esta lógica sin un navegador, mismo
 * patrón que `matchEntitiesByName` en `apps/backend/src/mcp/tools/gtm.tools.ts`.
 *
 * Ver AUDITORIA/plan de esta feature: nunca adivinar ante ambigüedad — un
 * solo candidato que matchee TODAS sus palabras contra la descripción es
 * `exactMatch`; empate o matches parciales quedan en `similarMatches` para
 * que el chat pida confirmación (texto o captura) en vez de elegir solo.
 */
import { levenshteinDistance } from '../lib/similarity.js';
import type { ElementCandidate, ElementPosition, PatternMatch, RawElementInfo } from './types.js';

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

/** Top tercio del viewport = header, tercio inferior = footer, si no columna izquierda/centro/derecha — heurística simple, no exacta, solo para desambiguar entre candidatos parecidos. */
export function computePosition(
  boundingBox: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number }
): ElementPosition {
  if (!boundingBox || viewport.width <= 0 || viewport.height <= 0) return 'unknown';

  const centerX = boundingBox.x + boundingBox.width / 2;
  const centerY = boundingBox.y + boundingBox.height / 2;

  if (centerY <= viewport.height / 3) return 'header';
  if (centerY >= (viewport.height * 2) / 3) return 'footer';
  if (centerX <= viewport.width / 3) return 'left';
  if (centerX >= (viewport.width * 2) / 3) return 'right';
  return 'center';
}

export function toElementCandidates(raw: RawElementInfo[], viewport: { width: number; height: number }): ElementCandidate[] {
  return raw.map((info) => ({
    selector: info.selector,
    visibleText: info.visibleText,
    tagName: info.tagName,
    position: computePosition(info.boundingBox, viewport),
    section: info.section,
  }));
}

interface ScoredCandidate {
  candidate: ElementCandidate;
  score: number;
  isFullWordMatch: boolean;
}

function scoreCandidate(
  candidate: ElementCandidate,
  descriptionWords: string[],
  mentionedPositions: Set<ElementPosition>
): ScoredCandidate {
  const candidateWords = tokenize(candidate.visibleText).filter((word) => !STOPWORDS.has(word) && word.length > 1);
  if (candidateWords.length === 0) {
    return { candidate, score: 0, isFullWordMatch: false };
  }

  const matchedCount = candidateWords.filter((word) => descriptionWords.some((dw) => wordsMatch(word, dw))).length;
  const isFullWordMatch = matchedCount === candidateWords.length;
  let score = matchedCount / candidateWords.length;
  if (mentionedPositions.has(candidate.position)) score += 0.15;

  return { candidate, score, isFullWordMatch };
}

/**
 * Regla igual a `matchEntitiesByName`: nunca adivinar ante ambigüedad. Un
 * único candidato que matchea el 100% de sus propias palabras (sin importar
 * el bonus de posición) es `exactMatch`; si hay empate en full-match, o solo
 * matches parciales, todo queda en `similarMatches` para que se pida
 * confirmación. Tope de 8 candidatos en `similarMatches` para no inundar el chat.
 */
export function matchElementsByDescription(
  candidates: ElementCandidate[],
  description: string
): { exactMatch: ElementCandidate | null; similarMatches: ElementCandidate[] } {
  const descriptionWords = tokenize(description).filter((word) => !STOPWORDS.has(word) && !QUANTIFIER_WORDS.has(word));
  const mentionedPositions = new Set<ElementPosition>();
  for (const word of descriptionWords) {
    const position = POSITION_KEYWORDS[word];
    if (position) mentionedPositions.add(position);
  }

  const scored = candidates
    .map((candidate) => scoreCandidate(candidate, descriptionWords, mentionedPositions))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { exactMatch: null, similarMatches: [] };

  const fullMatches = scored.filter((entry) => entry.isFullWordMatch);
  const partialMatches = scored.filter((entry) => !entry.isFullWordMatch);

  if (fullMatches.length === 1) {
    return {
      exactMatch: fullMatches[0].candidate,
      similarMatches: partialMatches.slice(0, 8).map((entry) => entry.candidate),
    };
  }

  // Sin match exacto único: ties de full-match primero, después los parciales.
  return {
    exactMatch: null,
    similarMatches: [...fullMatches, ...partialMatches].slice(0, 8).map((entry) => entry.candidate),
  };
}

interface ScoredGroup {
  signature: string;
  items: RawElementInfo[];
  score: number;
}

/**
 * Modo "patrón" de `browser_find_element` — "trackea todos los productos" no
 * tiene por qué compartir texto literal con ningún botón de producto en
 * particular, así que a diferencia de `matchElementsByDescription` (que
 * matchea contra el texto de CADA candidato), acá se agrupan primero los
 * candidatos que comparten `componentSignature` (mismo contenedor padre
 * clasificado, ver findElement en runner.ts) y se matchea la descripción
 * contra el NOMBRE DEL COMPONENTE (ej. "product-card" → "producto"). Un
 * grupo de una sola instancia se descarta — eso es coincidencia, no un
 * patrón repetido real.
 */
export function findPatternMatches(
  raw: RawElementInfo[],
  viewport: { width: number; height: number },
  description: string
): PatternMatch[] {
  const groups = new Map<string, RawElementInfo[]>();
  for (const info of raw) {
    if (!info.componentSignature) continue;
    const list = groups.get(info.componentSignature) ?? [];
    list.push(info);
    groups.set(info.componentSignature, list);
  }

  const descriptionWords = tokenize(description).filter((word) => !STOPWORDS.has(word) && !QUANTIFIER_WORDS.has(word));
  const mentionedPositions = new Set<ElementPosition>();
  for (const word of descriptionWords) {
    const position = POSITION_KEYWORDS[word];
    if (position) mentionedPositions.add(position);
  }

  const scoredGroups: ScoredGroup[] = [];
  for (const [signature, items] of groups) {
    if (items.length < 2) continue;
    const signatureWords = tokenize(signature.replace(/[-_]/g, ' ')).filter((word) => word.length > 1);
    if (signatureWords.length === 0) continue;

    const matchedCount = signatureWords.filter((word) => descriptionWords.some((dw) => wordsMatch(word, dw))).length;
    if (matchedCount === 0) continue;

    let score = matchedCount / signatureWords.length;
    const position = computePosition(items[0].boundingBox, viewport);
    if (mentionedPositions.has(position)) score += 0.15;
    scoredGroups.push({ signature, items, score });
  }

  scoredGroups.sort((a, b) => b.score - a.score);

  return scoredGroups.slice(0, 5).map(({ signature, items }) => {
    const first = items[0];
    return {
      selector: `.${signature} ${first.relativeSelector}`,
      instanceCount: items.length,
      sampleTexts: items
        .slice(0, 3)
        .map((item) => item.visibleText)
        .filter(Boolean),
      position: computePosition(first.boundingBox, viewport),
    };
  });
}
