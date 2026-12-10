'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import { useCurrentUser } from './use-current-user';
import type { AiProvider, ModelConfigView, ModelOption } from '../lib/types';

export function useModelConfig() {
  const { userId } = useCurrentUser();
  return useQuery({
    queryKey: ['model-config', userId],
    queryFn: () => api.get<ModelConfigView>(`/users/${userId}/model-config`),
    enabled: userId !== '',
  });
}

/** No persiste nada — consulta en vivo al proveedor con la API key que el usuario está por guardar (ver src/ai/models-catalog.ts). */
export function useAvailableModels() {
  return useMutation({
    mutationFn: (input: { provider: AiProvider; apiKey: string }) =>
      api.post<ModelOption[]>(`/model-providers/${input.provider}/available-models`, { apiKey: input.apiKey }),
  });
}

export function useSaveModelConfig() {
  const { userId } = useCurrentUser();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { provider: AiProvider; selectedModel: string; apiKey: string }) =>
      api.post<ModelConfigView>(`/users/${userId}/model-config`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['model-config', userId] });
    },
  });
}
