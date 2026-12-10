'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { FolderSyncResult } from '../lib/types';

/** "Sincronizar" en Catálogo (PLAN carpeta GTM Tracking Agent + Sincronizar) — limpia lo desactualizado y devuelve lo descubierto en la carpeta del agente, listo para adoptar fila por fila. */
export function useFolderSync(propertyAlias: string) {
  return useMutation({
    mutationFn: () => api.post<FolderSyncResult>(`/properties/${propertyAlias}/folder-sync`, {}),
  });
}

/** Adopta UNA entidad descubierta — nunca en lote, siempre un click explícito por fila. */
export function useAdoptFolderEntity(propertyAlias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { entityType: 'tag' | 'trigger' | 'variable'; entityId: string }) =>
      api.post<{ adopted: boolean }>(`/properties/${propertyAlias}/folder-sync/adopt`, input),
    // Adoptar renombra el tag/trigger/variable con [Agent] — ese cambio de
    // nombre puede terminar reflejándose en el catálogo tras publicarse, y es
    // un cambio real del workspace que Aprobación debe mostrar de inmediato
    // (aparece como "modificado" en el diff) — no solo el catálogo.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
      queryClient.invalidateQueries({ queryKey: ['diff', propertyAlias] });
    },
  });
}
