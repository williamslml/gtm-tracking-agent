import { describe, expect, it } from 'vitest';
import { hubOf, withPairs } from './property-pairs';
import type { ContainerRoleRecord } from '../hooks/use-container-role';

const record = (propertyAlias: string, roles: ContainerRoleRecord['roles'] | null, receivesFrom: string[] = []): ContainerRoleRecord => ({
  propertyAlias,
  roles: roles ?? [],
  confirmed: roles !== null,
  confirmedAt: null,
  confirmedBy: null,
  scope: { type: 'domain', host: 'sitio.com', routes: [] },
  receivesFrom,
});

const roles = [record('sitio', ['builder']), record('checkout', ['builder']), record('hub', ['tracking'], ['sitio', 'checkout'])];

describe('conexión de propiedades por roles', () => {
  it('lleva las plataformas al tracking y suma los relacionados al chat', () => {
    expect(hubOf(roles, 'sitio')).toBe('hub');
    expect(hubOf(roles, 'checkout')).toBe('hub');
    expect(hubOf(roles, 'otra')).toBe('otra');
    expect(withPairs(roles, ['sitio'], ['sitio', 'hub', 'checkout'])).toEqual(['sitio', 'hub', 'checkout']);
    expect(withPairs(roles, ['sitio'], ['sitio'])).toEqual(['sitio']);
  });

  it('una propiedad constructor y tracking configura sus plataformas en sí misma', () => {
    expect(hubOf([record('ambos', ['builder', 'tracking'], ['ambos'])], 'ambos')).toBe('ambos');
  });

  it('sin roles confirmados no cambia nada', () => {
    expect(hubOf([record('hub', null, [])], 'sitio')).toBe('sitio');
    expect(withPairs(undefined, ['sitio'], ['sitio', 'hub'])).toEqual(['sitio']);
  });
});
