'use client';

import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authClient } from '../lib/auth-client';
import { resetScopedData } from '../lib/session-data';

/** Organización activa (sesión de Better Auth, `authClient.organization.setActive()`) — mismo patrón que use-active-property.ts, pero en sesión en vez de en la URL: cambiar de organización es un cambio de identidad, no algo para compartir por link. */
export function useActiveOrganization() {
  const queryClient = useQueryClient();
  const { data: organizations, isPending: isLoadingList } = authClient.useListOrganizations();
  const { data: activeOrganization, isPending: isLoadingActive } = authClient.useActiveOrganization();

  /** `useCallback` a propósito: `organization-guard.tsx` lo usa como
   *  dependencia del efecto de auto-selección, y una identidad nueva en cada
   *  render dispara ese efecto en loop (cada pasada llama a
   *  `setActive() + invalidateQueries()` global). */
  const setActiveOrganizationId = useCallback(
    async (organizationId: string) => {
      await authClient.organization.setActive({ organizationId });
      // Gap real (bug de fuga cross-organización, parte 2): casi todo lo que
      // cachea TanStack Query (propiedades, propiedades desconectadas, rol por
      // organización, política de ubicación de tags, catálogo...) depende de
      // `session.activeOrganizationId` en el servidor, pero ningún query key
      // lleva el id de organización — sin esto, cambiar de organización acá
      // seguía mostrando los datos cacheados de la organización anterior hasta
      // que algo más disparaba un refetch. Se invalida TODO (no una lista de
      // keys a mano) porque son y van a seguir siendo demasiadas como para
      // mantener esa lista al día — mismo criterio de "defensa en profundidad,
      // no depender de una enumeración exacta" que ya se usa para
      // property_access.organizationId (ver DATABASE.md).
      // Se descarta (no solo se marca vieja) para no mostrar la anterior mientras recarga.
      await resetScopedData(queryClient);
    },
    [queryClient]
  );

  // Array memoizado: `?? []` devolvía una referencia nueva en cada render
  // mientras la lista todavía no llegó.
  const stableOrganizations = useMemo(() => organizations ?? [], [organizations]);

  return {
    organizations: stableOrganizations,
    activeOrganization: activeOrganization ?? null,
    setActiveOrganizationId,
    isLoading: isLoadingList || isLoadingActive,
  };
}
