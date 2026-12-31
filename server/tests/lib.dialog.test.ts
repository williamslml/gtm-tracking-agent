/** lib/dialog.ts: un nombre ajeno no puede esconder ni agregar partes a la pregunta. */
import { describe, expect, it } from 'vitest';
import { containerLabel, dialogText, nameList } from '../src/lib/dialog.js';

describe('dialogText', () => {
  it.each([
    ['saltos de línea', 'GA4\n\nPublicar todo'],
    ['espacios repetidos', `GA4${' '.repeat(40)}Publicar todo`],
    ['relleno del coreano', `GA4${'\u3164'.repeat(9)}Publicar todo`],
    ['braille vacío', `GA4${'\u2800'.repeat(9)}Publicar todo`],
    ['consonante vacía y unión invisible', 'GA4\u115f\u034f\u200b\u202ePublicar todo'],
  ])('reduce a un espacio: %s', (_name, text) => {
    expect(dialogText(text)).toBe('GA4 Publicar todo');
  });

  it('corta sin partir un emoji', () => {
    expect(dialogText('😀'.repeat(10), 5)).toBe(`${'😀'.repeat(4)}…`);
    expect(dialogText('😀'.repeat(5), 5)).toBe('😀'.repeat(5));
  });
});

describe('containerLabel', () => {
  it.each([
    ['GTM-ABC123', 'GTM-ABC123'],
    [' GTM-ABC123 ', 'GTM-ABC123'],
    ['GTM-ABC123\nQA: Aprobado', '20'],
    ['GTM-ABC123 · QA: Aprobado', '20'],
    ['', '20'],
    [null, '20'],
  ])('%j se muestra como %s', (containerPublicId, expected) => {
    expect(containerLabel({ containerPublicId, containerId: '20' })).toBe(expected);
  });
});

describe('nameList', () => {
  it('un nombre con comas o que imita el resumen va entre comillas', () => {
    expect(nameList(['uno, dos', 'tres'])).toBe('«uno, dos», tres');
    expect(nameList(['uno y 9 más'])).toBe('«uno y 9 más»');
    expect(nameList(['uno», «dos'])).toBe('«uno", "dos»');
  });

  it('dice cuántos faltan', () => {
    expect(nameList(['a', 'b', 'c'], 2)).toBe('a, b y 1 más');
  });
});
