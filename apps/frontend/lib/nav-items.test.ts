/**
 * Los links de navegación preservan la selección de propiedades activas
 * (`?properties=`) — bug real: el sidebar navegaba con href pelado, la URL
 * perdía el param y `useActiveProperties()` caía al fallback de 1 sola
 * propiedad al llegar a la pantalla nueva.
 */
import { describe, it, expect } from 'vitest';
import { withPropertiesQuery } from './nav-items';

describe('withPropertiesQuery', () => {
  it('sin selección de propiedades en la URL, deja el href igual (el fallback de useActiveProperties reusa el mismo criterio)', () => {
    expect(withPropertiesQuery('/pending', '')).toBe('/pending');
    expect(withPropertiesQuery('/pending', null)).toBe('/pending');
    expect(withPropertiesQuery('/pending', undefined)).toBe('/pending');
  });

  it('con 2 propiedades activas, las conserva en el href al navegar', () => {
    expect(withPropertiesQuery('/approval', 'sitio-web,landing-promo')).toBe(
      '/approval?properties=sitio-web%2Clanding-promo'
    );
  });

  it('codifica los alias (incluye la coma del separador), mismo formato que URLSearchParams', () => {
    expect(withPropertiesQuery('/catalog', 'sitio,landing,plan-b')).toBe(
      '/catalog?properties=sitio%2Clanding%2Cplan-b'
    );
  });

  it('apende con & si el href ya lleva su propia query', () => {
    expect(withPropertiesQuery('/', 'sitio-web')).toBe('/?properties=sitio-web');
    expect(withPropertiesQuery('/pending?tab=x', 'sitio-web')).toBe('/pending?tab=x&properties=sitio-web');
  });
});