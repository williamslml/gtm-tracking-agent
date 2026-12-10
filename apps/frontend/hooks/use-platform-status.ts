'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface PlatformStatus {
  platform: string;
  state: string;
  connection: { id: string; alias: string | null } | null;
}

/** Estado real de cada plataforma en GTM (listTags + getLiveVersion).
 *  Es el endpoint más caro (~2 + N llamadas a GTM, una por plantilla gallery).
 *  Se cachea 24 h y refresca cada hora. Solo se llama dentro del popup de
 *  Plataformas (scoped, nunca global). `staleTime: Infinity`: reabrir el popup
 *  no vuelve a consultar (ver el porqué en `use-platform-consents.ts`). */
export function usePlatformStatus(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['platform-status', propertyAlias],
    queryFn: () =>
      api.get<{ platforms: PlatformStatus[] }>(
        `/properties/${propertyAlias}/platform-status`
      ),
    enabled: propertyAlias !== null,
    staleTime: Infinity,
    refetchInterval: 60 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    gcTime: 24 * 60 * 60 * 1000,
  });
}
