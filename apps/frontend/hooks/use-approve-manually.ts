'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

/**
 * Aprobación manual (ARCHITECTURE.md 7.9) — la única salida real para un item
 * en `manual_required` cuyo bloqueo de Playwright es persistente: sin esto,
 * "Ejecutar" vuelve a correr la automatización, que se vuelve a bloquear,
 * indefinidamente. `note` es obligatoria a nivel API (approver+, `qa/routes.ts`)
 * — es una anulación explícita de una señal mecánica, no una lectura.
 */
export function useApproveManually(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ pendingItemId, note }: { pendingItemId: string; note: string }) =>
      api.post<{ approved: true }>(`/properties/${propertyAlias}/pending-items/${pendingItemId}/approve-manually`, {
        note,
      }),
    onSuccess: (_data, { pendingItemId }) => {
      queryClient.invalidateQueries({ queryKey: ['qa-result', pendingItemId] });
      // El item pasa a 'approved' — Pendientes/Aprobación deben reflejarlo de
      // inmediato, no solo tras el refetch de 5s de usePendingItems.
      queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] });
    },
  });
}
