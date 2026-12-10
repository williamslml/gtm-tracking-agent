/**
 * «Conexión de propiedades»: un contenedor constructor arma el evento y otro,
 * el de tracking, lo envía a las plataformas. Sale de los roles confirmados
 * (ver apps/backend/src/gtm/container-roles.ts), que reemplazan a los pares 1:1.
 */
import type { ContainerRoleRecord } from '../hooks/use-container-role';

type Roles = readonly ContainerRoleRecord[] | undefined;

const confirmedTrackers = (roles: Roles) => (roles ?? []).filter((record) => record.confirmed && record.roles.includes('tracking'));

/** Dónde se configuran las plataformas de una propiedad: el tracking que recibe de ella (puede ser ella misma), o ella misma. */
export function hubOf(roles: Roles, alias: string | null): string | null {
  if (!alias) return alias;
  return confirmedTrackers(roles).find((record) => record.receivesFrom.includes(alias))?.propertyAlias ?? alias;
}

/** Las propiedades elegidas más las relacionadas (constructor y tracking), solo entre las que existen. */
export function withPairs(roles: Roles, aliases: readonly string[], known: readonly string[]): string[] {
  const result = new Set(aliases);
  for (const tracker of confirmedTrackers(roles)) {
    const related = [tracker.propertyAlias, ...tracker.receivesFrom];
    if (related.some((alias) => aliases.includes(alias))) {
      for (const alias of related) if (known.includes(alias)) result.add(alias);
    }
  }
  return [...result];
}
