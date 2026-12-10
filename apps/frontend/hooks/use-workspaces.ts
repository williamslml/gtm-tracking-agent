'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { Workspace } from '../lib/types';

export const WORKSPACES_STALE_TIME_MS = 60 * 1000;

export function useWorkspaces(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['workspaces', propertyAlias],
    queryFn: () => api.get<Workspace[]>(`/properties/${propertyAlias}/workspaces`),
    enabled: propertyAlias !== null,
    staleTime: WORKSPACES_STALE_TIME_MS,
    gcTime: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}
