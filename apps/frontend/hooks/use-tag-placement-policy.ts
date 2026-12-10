'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export type TagPlacementMode = 'independent' | 'split_by_type';

export interface TagPlacementPair {
  customHtmlProperty: string;
  listenerProperty: string;
}

export interface TagPlacementPolicy {
  mode: TagPlacementMode;
  pairs: TagPlacementPair[];
}

/**
 * Respuesta del PUT: la política guardada más los receptores que ya tienen el
 * SDK publicado (aviso, nunca bloquea; ver src/gtm/tracking-sdk-hub.ts).
 */
export interface SavedTagPlacementPolicy extends TagPlacementPolicy {
  sdkOnHubAliases?: string[];
}

/** Política de en qué propiedad crear cada tipo de tag — ver src/gtm/tag-placement-policy.ts. Solo tiene sentido con 2+ propiedades, ver tag-placement-policy-card.tsx. */
export function useTagPlacementPolicy() {
  return useQuery({
    queryKey: ['tag-placement-policy'],
    queryFn: () => api.get<TagPlacementPolicy>('/organizations/active/tag-placement-policy'),
  });
}

export function useSetTagPlacementPolicy() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { mode: TagPlacementMode; pairs?: TagPlacementPair[] }) =>
      api.put<SavedTagPlacementPolicy>('/organizations/active/tag-placement-policy', input),
    onSuccess: (saved) => {
      // Escribir en la caché lo que el servidor confirmó en el mismo instante
      // del éxito: la invalidación sola deja un hueco (más notorio con el
      // delay artificial del demo) donde dirty ya es false pero la policy
      // vieja hace que tag-placement-policy-card.tsx borre los pares recién
      // guardados — la línea desaparece al cerrar y reabrir el diagrama.
      queryClient.setQueryData<TagPlacementPolicy>(['tag-placement-policy'], { mode: saved.mode, pairs: saved.pairs });
      queryClient.invalidateQueries({ queryKey: ['tag-placement-policy'] });
    },
  });
}