'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface PlatformSuggestion {
  platform: string;
  platformId: string;
  tagName: string;
}

/** IDs que el contenedor ya usa. Se piden solo al abrir el formulario de alta. */
export function usePlatformSuggestions(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['platform-suggestions', propertyAlias],
    queryFn: async () => {
      const response = await api.get<{ suggestions?: PlatformSuggestion[] }>(`/properties/${propertyAlias}/platform-suggestions`);
      return Array.isArray(response?.suggestions) ? response.suggestions : [];
    },
    enabled: propertyAlias !== null,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}
