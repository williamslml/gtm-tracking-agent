/**
 * Lógica pura de `browser_find_element`, sin Playwright.
 */
import { describe, expect, it } from 'vitest';
import {
  computePosition,
  findPatternMatches,
  matchElementsByDescription,
  positionOf,
} from '../src/browser/element-finder.js';
import type { CollectedElement, ElementCandidate } from '../src/browser/types.js';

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

function collected(overrides: Partial<CollectedElement> = {}): CollectedElement {
  return {
    index: 0,
    kind: 'button',
    tagName: 'button',
    visibleText: 'Cotizar',
    hints: '',
    boundingBox: { x: 10, y: 10, width: 50, height: 20 },
    landmark: null,
    components: [],
    isInsideSharedHost: false,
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

describe('positionOf', () => {
  const viewport = { width: 1200, height: 900, pageHeight: 5000 };

  it('manda la zona de la página, no la altura', () => {
    expect(positionOf(collected({ landmark: 'footer' }), viewport)).toBe('footer');
  });

  it('en una página larga, lo que está debajo de la primera pantalla no es el pie', () => {
    const at = (y: number) => positionOf(collected({ boundingBox: { x: 575, y, width: 50, height: 20 } }), viewport);
    expect(at(2000)).toBe('center');
    expect(at(4900)).toBe('footer');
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
    const { similarMatches } = matchElementsByDescription(
      candidates,
      'el botón de Cotizar que está arriba en el header'
    );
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

  const named = (kind: CollectedElement['kind'], visibleText: string, hints = '') => ({
    ...collected({ kind, visibleText, hints }),
    position: 'center' as const,
  });

  it('el texto más completo gana: «Add to cart» no empata con «Cart»', () => {
    const { exactMatch } = matchElementsByDescription(
      [named('link', 'Cart'), named('button', 'Add to cart')],
      'botón Add to cart'
    );
    expect(exactMatch?.visibleText).toBe('Add to cart');
  });

  it.each([
    ['campo de contraseña', 'Password'],
    ['el campo del correo', 'Email'],
    ['campo de país', 'Country'],
    ['formulario', 'Checkout'],
  ])('«%s» encuentra el campo de un sitio en inglés', (description, expected) => {
    const elements = [
      named('field', 'Password', 'pwd'),
      named('field', 'Email', 'user_email'),
      named('field', 'Country'),
      named('form', 'Checkout'),
      named('button', 'Password help'),
    ];
    expect(matchElementsByDescription(elements, description).exactMatch?.visibleText).toBe(expected);
  });

  it('un botón y un formulario con el mismo nombre no empatan si no se pidió el formulario', () => {
    const elements = [named('form', 'Contacto'), named('button', 'Contacto')];
    expect(matchElementsByDescription(elements, 'Contacto').exactMatch?.kind).toBe('button');
    expect(matchElementsByDescription(elements, 'el formulario de contacto').exactMatch?.kind).toBe('form');
  });

  it('dos campos que cumplen lo pedido no eligen ninguno', () => {
    const { exactMatch, similarMatches } = matchElementsByDescription(
      [named('field', 'Email'), named('field', 'Email', 'newsletter')],
      'campo de correo'
    );
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(2);
  });

  it('un nombre técnico orienta, pero no basta para dar por bueno un botón', () => {
    const { exactMatch, similarMatches } = matchElementsByDescription(
      [named('button', 'Continuar', 'login-button')],
      'botón de login'
    );
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(1);
  });

  it('un elemento que comparte componente web no es exacto: su selector tomaría todo el componente', () => {
    const { exactMatch, similarMatches } = matchElementsByDescription(
      [{ ...named('button', 'Comprar'), isInsideSharedHost: true }],
      'botón Comprar'
    );
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(1);
  });
});

describe('findPatternMatches (componente repetido)', () => {
  const viewport = { width: 1200, height: 900 };
  const inComponent = (name: string, selector: string, count: number, texts: string[] = []) =>
    Array.from({ length: count }, (_, index) =>
      collected({ index, visibleText: texts[index] ?? 'Agregar', components: [{ name, selector, instances: count }] })
    );

  it('reconoce el componente por su nombre, también si está en inglés', () => {
    const cards = inComponent('product-card', '.product-card button', 3, ['Zapatillas', 'Remera', 'Pantalón']);
    const [match] = findPatternMatches(cards, viewport, 'todos los productos');
    expect(match).toMatchObject({
      selector: '.product-card button',
      instanceCount: 3,
      sampleTexts: ['Zapatillas', 'Remera', 'Pantalón'],
    });
    expect(findPatternMatches(cards, viewport, 'todas las tarjetas')).toHaveLength(1);
  });

  it('reconoce el texto que comparten y prefiere el selector que no atrapa otros', () => {
    const buttons = inComponent('add-to-cart', 'a.add-to-cart', 3, ['Add to cart', 'Add to cart', 'Add to cart']);
    buttons.forEach((button) => button.components.push({ name: 'panel', selector: '.panel a', instances: 9 }));
    const others = Array.from({ length: 6 }, (_, index) =>
      collected({
        index: index + 3,
        visibleText: 'Ver',
        components: [{ name: 'panel', selector: '.panel a', instances: 9 }],
      })
    );
    expect(findPatternMatches([...buttons, ...others], viewport, 'botones Add to cart')[0]).toMatchObject({
      selector: 'a.add-to-cart',
      instanceCount: 3,
    });
  });

  it('descarta un grupo de uno solo, lo que no coincide y lo que no tiene componente', () => {
    expect(findPatternMatches(inComponent('hero-cta', '.hero-cta button', 1), viewport, 'todos los hero')).toHaveLength(
      0
    );
    expect(
      findPatternMatches(
        inComponent('product-card', '.product-card button', 2),
        viewport,
        'todos los formularios de contacto'
      )
    ).toHaveLength(0);
    expect(findPatternMatches([collected(), collected({ index: 1 })], viewport, 'todos los Cotizar')).toHaveLength(0);
  });

  it('los enlaces del pie', () => {
    const links = inComponent('footer', 'footer a', 2).map((link) => ({ ...link, kind: 'link' as const }));
    expect(findPatternMatches(links, viewport, 'todos los enlaces del pie')[0]?.selector).toBe('footer a');
  });
});
