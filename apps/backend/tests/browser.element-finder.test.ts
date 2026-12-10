/**
 * Lógica pura de `browser_find_element` — sin Playwright, mismo patrón que
 * find-entity.test.ts para `matchEntitiesByName`. Ver ARCHITECTURE.md 7.6.
 */
import { describe, expect, it } from 'vitest';
import {
  computePosition,
  findPatternMatches,
  matchElementsByDescription,
  toElementCandidates,
} from '../src/browser/element-finder.js';
import type { ElementCandidate, RawElementInfo } from '../src/browser/types.js';

function candidate(overrides: Partial<ElementCandidate> = {}): ElementCandidate {
  return {
    selector: '#btn',
    visibleText: 'Cotizar',
    tagName: 'button',
    position: 'unknown',
    section: null,
    ...overrides,
  };
}

function rawElement(overrides: Partial<RawElementInfo> = {}): RawElementInfo {
  return {
    selector: '#btn',
    visibleText: 'Cotizar',
    tagName: 'button',
    boundingBox: { x: 10, y: 10, width: 50, height: 20 },
    componentSignature: null,
    relativeSelector: 'button',
    section: null,
    ...overrides,
  };
}

describe('computePosition', () => {
  const viewport = { width: 1200, height: 900 };

  it('sin bounding box devuelve unknown', () => {
    expect(computePosition(null, viewport)).toBe('unknown');
  });

  it('tercio superior es header', () => {
    expect(computePosition({ x: 500, y: 10, width: 100, height: 20 }, viewport)).toBe('header');
  });

  it('tercio inferior es footer', () => {
    expect(computePosition({ x: 500, y: 850, width: 100, height: 20 }, viewport)).toBe('footer');
  });

  it('columna izquierda del tercio medio es left', () => {
    expect(computePosition({ x: 10, y: 450, width: 50, height: 20 }, viewport)).toBe('left');
  });

  it('columna derecha del tercio medio es right', () => {
    expect(computePosition({ x: 1100, y: 450, width: 50, height: 20 }, viewport)).toBe('right');
  });

  it('el medio del tercio medio es center', () => {
    expect(computePosition({ x: 575, y: 450, width: 50, height: 20 }, viewport)).toBe('center');
  });
});

describe('toElementCandidates', () => {
  it('arma ElementCandidate calculando la posición de cada RawElementInfo', () => {
    const raw: RawElementInfo[] = [rawElement({ selector: '#a' })];
    const [result] = toElementCandidates(raw, { width: 1200, height: 900 });
    expect(result).toEqual({ selector: '#a', visibleText: 'Cotizar', tagName: 'button', position: 'header', section: null });
  });

  it('pasa `section` sin tocar cuando el RawElementInfo trae contexto de sección (antes se descartaba, ver runner.ts analyzeElement)', () => {
    const section = { selector: '.hero', description: 'section.hero → [a.cta "Comenzar a estudiar"]' };
    const raw: RawElementInfo[] = [rawElement({ selector: '#a', section })];
    const [result] = toElementCandidates(raw, { width: 1200, height: 900 });
    expect(result.section).toEqual(section);
  });
});

describe('matchElementsByDescription', () => {
  it('un único candidato cuyo texto aparece completo en la descripción es exactMatch', () => {
    const candidates = [candidate({ visibleText: 'Cotizar' }), candidate({ visibleText: 'Contacto', selector: '#b' })];
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, 'el botón verde que dice Cotizar');
    expect(exactMatch?.visibleText).toBe('Cotizar');
    expect(similarMatches).toHaveLength(0);
  });

  it('tolera tildes/mayúsculas', () => {
    const candidates = [candidate({ visibleText: 'Cotización' })];
    const { exactMatch } = matchElementsByDescription(candidates, 'EL BOTON DE COTIZACION');
    expect(exactMatch?.visibleText).toBe('Cotización');
  });

  it('tolera typos chicos (distancia de edición)', () => {
    const candidates = [candidate({ visibleText: 'Cotizar' })];
    const { exactMatch } = matchElementsByDescription(candidates, 'el boton que dice Cotisar');
    expect(exactMatch?.visibleText).toBe('Cotizar');
  });

  it('dos candidatos con el mismo texto (empate en full-match) no eligen ninguno solo', () => {
    const candidates = [
      candidate({ visibleText: 'Cotizar', selector: '#a' }),
      candidate({ visibleText: 'Cotizar', selector: '#b' }),
    ];
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, 'el botón que dice Cotizar');
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(2);
  });

  it('candidatos parecidos pero no exactos quedan en similarMatches, sin exactMatch', () => {
    const candidates = [
      candidate({ visibleText: 'Cotizar ahora', selector: '#a' }),
      candidate({ visibleText: 'Cotizar después', selector: '#b' }),
    ];
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, 'el botón de Cotizar');
    expect(exactMatch).toBeNull();
    expect(similarMatches.map((c) => c.selector).sort()).toEqual(['#a', '#b']);
  });

  it('sin ningún candidato parecido, devuelve todo vacío (nunca inventa)', () => {
    const candidates = [candidate({ visibleText: 'Contacto' })];
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, 'el botón de Comprar ahora');
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(0);
  });

  it('una pista de ubicación que coincide desempata a favor del candidato en esa posición', () => {
    const candidates = [
      candidate({ visibleText: 'Cotizar', selector: '#header-cta', position: 'header' }),
      candidate({ visibleText: 'Cotizar', selector: '#footer-cta', position: 'footer' }),
    ];
    const { similarMatches } = matchElementsByDescription(candidates, 'el botón de Cotizar que está arriba en el header');
    expect(similarMatches[0].selector).toBe('#header-cta');
  });

  it('un candidato sin texto visible (ícono sin aria-label) nunca matchea por descripción', () => {
    const candidates = [candidate({ visibleText: '' })];
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, 'el botón de Cotizar');
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(0);
  });

  it('singular/plural en español matchea por prefijo, sin stemmer (sección 4/8 del plan)', () => {
    const candidates = [candidate({ visibleText: 'Productos' })];
    const { exactMatch } = matchElementsByDescription(candidates, 'el card de producto');
    expect(exactMatch?.visibleText).toBe('Productos');
  });
});

describe('findPatternMatches (modo "pattern" — "trackea todos los productos", componente repetido)', () => {
  const viewport = { width: 1200, height: 900 };

  it('agrupa candidatos que comparten componentSignature y arma el selector generalizado', () => {
    const raw = [
      rawElement({ selector: '#p1', componentSignature: 'product-card', relativeSelector: 'button.cta-comprar' }),
      rawElement({ selector: '#p2', componentSignature: 'product-card', relativeSelector: 'button.cta-comprar' }),
      rawElement({ selector: '#p3', componentSignature: 'product-card', relativeSelector: 'button.cta-comprar' }),
    ];
    const [match] = findPatternMatches(raw, viewport, 'todos los productos');
    expect(match).toMatchObject({ selector: '.product-card button.cta-comprar', instanceCount: 3 });
  });

  it('descarta grupos de una sola instancia — coincidencia, no patrón repetido', () => {
    const raw = [rawElement({ componentSignature: 'hero-cta' })];
    expect(findPatternMatches(raw, viewport, 'todos los cotizar')).toHaveLength(0);
  });

  it('ignora candidatos sin componentSignature (sin ancestro con clase dentro del tope de 6 niveles)', () => {
    const raw = [
      rawElement({ selector: '#a', componentSignature: null }),
      rawElement({ selector: '#b', componentSignature: null }),
    ];
    expect(findPatternMatches(raw, viewport, 'todos los botones')).toHaveLength(0);
  });

  it('un cuantificador ("todos") no interfiere con el matching contra el nombre del componente', () => {
    const raw = [
      rawElement({ selector: '#f1', componentSignature: 'footer-link' }),
      rawElement({ selector: '#f2', componentSignature: 'footer-link' }),
    ];
    const matches = findPatternMatches(raw, viewport, 'todos los links del footer');
    expect(matches).toHaveLength(1);
    expect(matches[0].selector).toBe('.footer-link button');
  });

  it('sin ningún grupo cuyo nombre matchee la descripción, no inventa un patrón', () => {
    const raw = [
      rawElement({ selector: '#p1', componentSignature: 'product-card' }),
      rawElement({ selector: '#p2', componentSignature: 'product-card' }),
    ];
    expect(findPatternMatches(raw, viewport, 'todos los formularios de contacto')).toHaveLength(0);
  });

  it('sampleTexts trae hasta 3 ejemplos para que el usuario confirme qué encontró', () => {
    const raw = [
      rawElement({ selector: '#p1', componentSignature: 'product-card', visibleText: 'Zapatillas' }),
      rawElement({ selector: '#p2', componentSignature: 'product-card', visibleText: 'Remera' }),
      rawElement({ selector: '#p3', componentSignature: 'product-card', visibleText: 'Pantalón' }),
      rawElement({ selector: '#p4', componentSignature: 'product-card', visibleText: 'Campera' }),
    ];
    const [match] = findPatternMatches(raw, viewport, 'todos los productos');
    expect(match.instanceCount).toBe(4);
    expect(match.sampleTexts).toEqual(['Zapatillas', 'Remera', 'Pantalón']);
  });
});
