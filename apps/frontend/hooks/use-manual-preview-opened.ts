'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

/**
 * QA manual real (ARCHITECTURE.md 7.7/7.8, corregido tras auditoría) — el
 * link lo arma y lo abre el propio componente (`manual-qa-link.ts`,
 * `window.open`, síncrono dentro del click para no chocar con el bloqueo de
 * popups). Este hook solo deja constancia de quién y cuándo lo abrió; nunca
 * corre nada del lado del servidor, así que no hay ningún resultado que
 * esperar de vuelta.
 */
export function useManualPreviewOpened(propertyAlias: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (pendingItemId: string) =>
      api.post<{ recorded: true }>(`/properties/${propertyAlias}/pending-items/${pendingItemId}/manual-preview-opened`),
    onSuccess: (_data, pendingItemId) => {
      queryClient.invalidateQueries({ queryKey: ['qa-result', pendingItemId] });
    },
  });
}
