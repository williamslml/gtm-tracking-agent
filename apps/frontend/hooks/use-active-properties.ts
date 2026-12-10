'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useProperties } from './use-properties';

function subscribeToUrlChanges(callback: () => void) {
  if (typeof window === 'undefined') return () => undefined;
  const handleLocationChange = () => callback();
  window.addEventListener('popstate', handleLocationChange);
  window.addEventListener('hashchange', handleLocationChange);
  window.addEventListener('locationchange', handleLocationChange);
  return () => {
    window.removeEventListener('popstate', handleLocationChange);
    window.removeEventListener('hashchange', handleLocationChange);
    window.removeEventListener('locationchange', handleLocationChange);
  };
}

function readUrlSnapshot() {
  if (typeof window === 'undefined') return '/';
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Propiedades activas (1 o más) compartidas por toda la app — reemplaza al
 * viejo `useActiveProperty` (single) y al estado local que tenía
 * `chat-property-selector.tsx`. Vive en `?properties=alias1,alias2` para que
 * la URL sea recargable/compartible, mismo criterio que el hook anterior.
 *
 * Caso de uso real (pedido explícito): contratos de evento cruzado —
 * Custom HTML en la propiedad X, trigger/evento que lo escucha en la
 * propiedad Y (ARCHITECTURE.md 12.2/12.3) — el usuario marca X e Y una sola
 * vez acá y se mueve entre ellas sin reabrir el selector en cada pantalla.
 *
 * Si no hay ninguna en la URL, cae a la primera propiedad conectada (mismo
 * criterio de auto-selección que tenía `useActiveProperty` y
 * `chat-property-selector.tsx` con 1 sola propiedad accesible).
 */
export function useActiveProperties() {
  const { data: properties, isLoading, isError, error, refetch } = useProperties();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlSnapshot = useSyncExternalStore(subscribeToUrlChanges, readUrlSnapshot, () => '/');

  const pathnameFromUrl = urlSnapshot.includes('?') ? urlSnapshot.slice(0, urlSnapshot.indexOf('?')) : urlSnapshot;
  const searchFromUrl = urlSnapshot.includes('?') ? urlSnapshot.slice(urlSnapshot.indexOf('?') + 1) : '';
  const currentPathname = pathname || pathnameFromUrl || '/';
  const params = useMemo(
    () => new URLSearchParams(searchParams?.toString() ?? searchFromUrl),
    [searchFromUrl, searchParams]
  );
  const urlSearch = params.toString();

  const fromUrl = params.get('properties');
  const firstPropertyAlias = properties?.[0]?.alias;
  // Gap real encontrado (bug de fuga cross-organización, parte 2): un alias
  // en la URL puede quedar de una organización anterior (cambiar de
  // organización no limpia `?properties=`) — validarlo siempre contra la
  // lista real de `properties` (ya acotada a la organización activa por el
  // servidor) antes de confiar en él. Si no pertenece, se descarta y cae al
  // mismo fallback de siempre (primera propiedad disponible).
  const validFromUrlKey = fromUrl
    ? fromUrl
        .split(',')
        .filter((alias) => properties?.some((property) => property.alias === alias))
        .join(',')
    : '';
  // Memoizado por CONTENIDO (strings), no por el array en sí — gap real
  // encontrado antes: sin esto, cada render arma un array nuevo, y cualquier
  // `useEffect` de un consumidor que lo tenga como dependencia (ej.
  // workspace-picker.tsx) entra en loop infinito de re-render (la
  // dependencia "cambia" en cada render aunque el contenido sea el mismo).
  const activeAliases = useMemo(
    () =>
      validFromUrlKey ? validFromUrlKey.split(',').filter(Boolean) : firstPropertyAlias ? [firstPropertyAlias] : [],
    [validFromUrlKey, firstPropertyAlias]
  );

  /** Propiedad actual: la que el usuario tiene seleccionada (la primera de
   *  las activas, o la que está en el estado local de cada panel). Misma
   *  fórmula que `approval-panel.tsx:227`, `history-panel.tsx:183`, etc. */
  const currentAlias = activeAliases[0] ?? null;

  const setActiveProperties = useCallback(
    (aliases: string[]) => {
      if (typeof window === 'undefined') return;
      const nextParams = new URLSearchParams(urlSearch);
      if (aliases.length === 0) {
        nextParams.delete('properties');
      } else {
        nextParams.set('properties', aliases.join(','));
      }

      const nextUrl = nextParams.toString() ? `${currentPathname}?${nextParams.toString()}` : currentPathname;
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (currentUrl !== nextUrl) {
        if (router && typeof router.replace === 'function') {
          router.replace(nextUrl);
          return;
        }
        window.history.replaceState(null, '', nextUrl);
        window.dispatchEvent(new Event('locationchange'));
      }
    },
    [currentPathname, router, urlSearch]
  );

  const toggleProperty = useCallback(
    (alias: string) => {
      const next = activeAliases.includes(alias) ? activeAliases.filter((a) => a !== alias) : [...activeAliases, alias];
      setActiveProperties(next);
    },
    [activeAliases, setActiveProperties]
  );

  return {
    properties: properties ?? [],
    activeAliases,
    currentAlias,
    setActiveProperties,
    toggleProperty,
    isLoading,
    isError,
    error,
    refetch,
  };
}
