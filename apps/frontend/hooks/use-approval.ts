'use client';

import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { WorkspaceDiff } from '../lib/types';

/** El diff cuesta cuatro lecturas de GTM; evita repetirlas al remontar rutas en pocos segundos. */
export const WORKSPACE_DIFF_STALE_TIME_MS = 60 * 1000;

/** `workspaceId` explícito para revisar un workspace aislado — sin él, el backend usa el activo de la propiedad (ver use-pending-items.ts). */
export function useWorkspaceDiff(propertyAlias: string | null, workspaceId: string | null) {
  return useQuery({
    queryKey: ['diff', propertyAlias, workspaceId],
    queryFn: () => {
      const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
      return api.get<WorkspaceDiff>(`/properties/${propertyAlias}/diff${query}`);
    },
    enabled: propertyAlias !== null,
    staleTime: WORKSPACE_DIFF_STALE_TIME_MS,
    // Al volver a la pantalla se muestra lo último leído mientras se actualiza.
    gcTime: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/**
 * Aprobar = crear la versión sobre el workspace elegido y publicarla en el
 * mismo click (ver src/approval/routes.ts) — dos requests HTTP encadenados,
 * ambos disparados por este único clic humano (ver CLAUDE.md, regla no
 * negociable: el approvalRecordId nace acá, nunca lo genera el modelo).
 *
 * Bug real encontrado en auditoría: si el POST de `/versions` tenía éxito
 * pero el de `/publish` fallaba (red, timeout), un reintento del mismo click
 * creaba OTRA versión real en GTM en vez de reintentar publicar la que ya
 * existía — con el tiempo, versiones huérfanas ensuciando el historial sin
 * que nadie se entere. `pendingVersionRef` recuerda la versión ya creada (y
 * nunca publicada) de este mismo property+workspace, para que el próximo
 * intento reutilice esa versión en vez de crear una nueva. Se descarta en
 * cuanto publicar tiene éxito, o si cambia la propiedad/workspace (nunca
 * reusar una versión de otro contexto).
 */
export function useApprovePublish(propertyAlias: string | null, workspaceId: string | null) {
  const queryClient = useQueryClient();
  const pendingVersionRef = useRef<{ propertyAlias: string | null; workspaceId: string | null; selection: string; containerVersionId: string } | null>(null);

  return useMutation({
    mutationFn: async ({ itemIds }: { itemIds?: string[] } = {}) => {
      const pending = pendingVersionRef.current;
      // La versión creada solo sirve para la misma selección.
      const selection = [...(itemIds ?? [])].sort().join(',');
      const reusable = pending && pending.propertyAlias === propertyAlias && pending.workspaceId === workspaceId && pending.selection === selection;

      const containerVersionId = reusable
        ? pending!.containerVersionId
        : (
            await api.post<{ containerVersionId: string }>(
              `/properties/${propertyAlias}/versions`,
              // itemIds (selección por checkbox del Panel de aprobación) acota
              // qué pasa activo; sin itemIds publica el workspace completo
              // (comportamiento de siempre, ver src/approval/routes.ts).
              workspaceId
                ? { workspaceId, ...(itemIds && itemIds.length > 0 ? { itemIds } : {}) }
                : undefined
            )
          ).containerVersionId;

      try {
        const result = await api.post<{ published: boolean }>(`/properties/${propertyAlias}/publish`, { containerVersionId });
        pendingVersionRef.current = null;
        return result;
      } catch (error) {
        // Una versión rechazada por inválida no se reintenta: se crea otra.
        const invalid = (error as { code?: string }).code === 'VALIDATION_ERROR';
        pendingVersionRef.current = invalid ? null : { propertyAlias, workspaceId, selection, containerVersionId };
        throw error;
      }
    },
    onSuccess: () => {
      // Por prefijo: el menú y los paneles usan claves distintas para lo mismo.
      queryClient.invalidateQueries({ queryKey: ['diff', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['publish-history', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
    // Crear la versión reemplaza el workspace usado por uno nuevo (mismo caso
    // que useRunQa), también si después falla la publicación: hay que volver a
    // leer cuál está activo para no quedar apuntando a uno que ya no existe.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['properties'] }),
        queryClient.invalidateQueries({ queryKey: ['workspaces', propertyAlias] }),
      ]),
  });
}
