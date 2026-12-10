'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { Rejection } from '../lib/types';

export function useRejections(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['rejections', propertyAlias],
    queryFn: () => api.get<Rejection[]>(`/properties/${propertyAlias}/rejections`),
    enabled: propertyAlias !== null,
  });
}

/** No toca approval_records ni llama a ninguna tool de GTM — el workspace acumulado sigue como está (ver src/approval/rejections.ts). `itemIds` (selección por checkbox del Panel de aprobación) acota el rechazo a esos items; sin itemIds se rechaza el workspace completo. */
export function useRejectWorkspace(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { workspaceId: string; note?: string; itemIds?: string[] }) =>
      api.post<{ id: string }>(`/properties/${propertyAlias}/reject`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rejections', propertyAlias] });
      // Rechazar marca rejectedAt/rejectedNote en pending_items — Pendientes/
      // Aprobación deben reflejarlo de inmediato, no solo tras el refetch de
      // 5s de usePendingItems (use-pending-items.ts).
      queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] });
    },
  });
}
