'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { PublishHistoryEntry } from '../lib/types';

export function usePublishHistory(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['publish-history', propertyAlias],
    queryFn: () => api.get<PublishHistoryEntry[]>(`/properties/${propertyAlias}/publish-history`),
    enabled: propertyAlias !== null,
  });
}

/** Mismo patrón que /publish: el approvalRecordId nace en este request, disparado por el clic humano de confirmación (ver src/rollback/routes.ts). */
export function useRollback(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    // Compartida por todas las filas del historial: mientras una reversión está
    // en curso ninguna otra puede lanzar una segunda publicación.
    mutationKey: ['rollback', propertyAlias],
    mutationFn: (input: { targetVersionId: string }) => api.post<{ published: boolean }>(`/properties/${propertyAlias}/rollback`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['publish-history', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
      // El rollback cambia el "live" real de GTM — mismo efecto que publicar
      // (useApprovePublish, use-approval.ts), así que el diff/pending de
      // Aprobación quedan comparando contra un live viejo si no se invalidan.
      // Sin `workspaceId` acá (el hook no lo recibe): se invalida por prefijo
      // — TanStack matchea cualquier query cuya key empiece con este array,
      // sin importar el workspaceId exacto (mismo criterio que use-catalog.ts).
      queryClient.invalidateQueries({ queryKey: ['diff', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] });
    },
  });
}

/** Borrado real con plazo de 30 días, cancelable — mismo patrón que useOrganizationDeletion (src/rollback/publish-history-deletion.ts). */
export function useRequestPublishHistoryDeletion(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api.post<{ deletedAt: string; daysUntilDeletion: number }>(`/properties/${propertyAlias}/publish-history/${id}/deletion-request`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['publish-history', propertyAlias] }),
  });
}

export function useCancelPublishHistoryDeletion(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api.delete<{ cancelled: true }>(`/properties/${propertyAlias}/publish-history/${id}/deletion-request`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['publish-history', propertyAlias] }),
  });
}
