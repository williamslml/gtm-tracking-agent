/**
 * Qué propiedades cuenta el número de «Aprobación» del menú: exactamente las que
 * muestra la pantalla. Antes el menú sumaba todas las propiedades activas y la
 * pantalla mostraba solo una (la primera, o la elegida), así que 27 en el menú
 * eran 21 en la lista. Ahora ambos salen de esta función y de `countReadyForApproval`.
 */
import { useSyncExternalStore } from 'react';

/** Valor de «ver todas las propiedades activas a la vez» (ver `active-property-switcher.tsx`). */
export const ALL_PROPERTIES = '__all__';

export function approvalScope(activeAliases: readonly string[], viewed: string | null): { aliases: string[]; isAll: boolean } {
  const isAll = viewed === ALL_PROPERTIES && activeAliases.length > 1;
  const primary = (viewed && activeAliases.includes(viewed) ? viewed : activeAliases[0]) ?? null;
  if (!primary) return { aliases: [], isAll: false };
  if (!isAll) return { aliases: [primary], isAll: false };
  // La pantalla fusiona la propiedad principal con la primera otra activa.
  const secondary = activeAliases.find((alias) => alias !== primary);
  return { aliases: secondary ? [primary, secondary] : [primary], isAll: true };
}

/** Propiedad que se está viendo en Aprobación. Compartida para que el menú cuente lo mismo que la pantalla. */
let viewedAlias: string | null = null;
const listeners = new Set<() => void>();

export function setViewedAlias(alias: string | null): void {
  if (alias === viewedAlias) return;
  viewedAlias = alias;
  listeners.forEach((listener) => listener());
}

export function useViewedAlias(): [string | null, (alias: string | null) => void] {
  const value = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => viewedAlias,
    () => null
  );
  return [value, setViewedAlias];
}
