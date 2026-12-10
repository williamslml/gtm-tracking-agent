'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { PendingItem, RunQaResponse } from '../lib/types';

/**
 * `workspaceId` es opcional — sin él, el backend usa el `activeWorkspaceId`
 * de la propiedad (mismo comportamiento de siempre). Se manda explícito
 * cuando se eligió un workspace aislado en WorkspaceSwitcher.
 * El QA corre async vía Inngest (ver src/qa/routes.ts) — refetch corto para
 * reflejar el avance sin que el usuario tenga que recargar.
 */
export function usePendingItems(propertyAlias: string | null, workspaceId: string | null) {
  return useQuery({
    queryKey: ['pending-items', propertyAlias, workspaceId],
    queryFn: () => {
      const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
      return api.get<PendingItem[]>(`/properties/${propertyAlias}/pending-items${query}`);
    },
    enabled: propertyAlias !== null,
    refetchInterval: 5000,
    gcTime: 30 * 60 * 1000,
  });
}

/**
 * `itemIds` opcional (FAB "Ejecutar" del Panel de Pendientes, selección por
 * checkbox) — acota la corrida a esos items en vez de todo el workspace; sin
 * seleccionar nada se corre todo lo elegible, igual que siempre.
 */
export function useRunQa(propertyAlias: string | null, workspaceId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (itemIds?: string[]) =>
      api.post<RunQaResponse>(`/properties/${propertyAlias}/pending-items/run-qa`, {
        ...(workspaceId ? { workspaceId } : undefined),
        ...(itemIds && itemIds.length > 0 ? { itemIds } : undefined),
      }),
    // Validar crea una versión, y Tag Manager reemplaza el workspace usado por
    // uno nuevo: hay que volver a leer cuál está activo, también si algo falla.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['properties'] }),
        queryClient.invalidateQueries({ queryKey: ['workspaces', propertyAlias] }),
        queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] }),
        queryClient.invalidateQueries({ queryKey: ['diff', propertyAlias] }),
      ]),
  });
}
