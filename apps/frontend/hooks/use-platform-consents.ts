'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { ContainerScope } from './use-container-role';

export interface PlatformConsent {
  id: string;
  platform: string;
  platformId: string | null;
  alias: string | null;
  revokedAt: string | null;
  galleryOwner: string | null;
  galleryRepository: string | null;
  /** Dónde aplica; `null` = todo el alcance del contenedor que la envía. */
  scope?: ContainerScope | null;
}

/** Conexiones configuradas (consentimientos) de una propiedad. Cacheada y
 *  compartida por todo el producto (pill, panel, chat). Refresca cada hora
 *  y se mantiene 24 h en memoria + localStorage (si persistClient está activo).
 *
 *  `staleTime: Infinity`: el hook se deshabilita cuando no hay propiedad
 *  (fuera de Ajustes) y React Query reconsulta al reactivarse por la rama
 *  `shouldFetchOptionally`, que ignora `refetchOnMount` y solo mira si el
 *  dato envejeció — con un `staleTime` corto, cada reapertura del popup
 *  disparaba un request real. La cadencia queda en el `refetchInterval`
 *  (timer propio, independiente del `staleTime`), el clic en sincronizar y
 *  las invalidaciones posteriores a cada mutación. */
export function usePlatformConsents(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['platform-consents', propertyAlias],
    queryFn: () =>
      api.get<{ consents: PlatformConsent[]; warnings?: string[] }>(
        `/properties/${propertyAlias}/platform-consents`
      ),
    enabled: propertyAlias !== null,
    staleTime: Infinity,
    refetchInterval: 60 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    gcTime: 24 * 60 * 60 * 1000,
  });
}
