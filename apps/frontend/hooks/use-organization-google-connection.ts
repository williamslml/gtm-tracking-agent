'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface OrganizationGoogleConnection {
  connected: boolean;
  email?: string | null;
  providerId?: string;
  /** Fila `providerId='google'` heredada del backfill/camino sin el Client dedicado configurado (ver ARCHITECTURE.md 13.7) — el aviso de "reconecta para independizarla" se muestra con esto. */
  isLegacyLoginAccount?: boolean;
  hasManageUsersScope?: boolean;
  connectedByUserId?: string;
  /** false = quien la conectó ya no es miembro de esta organización. */
  connectedByIsMember?: boolean;
  connectedAt?: string;
}

export type RequestConnectionResult = { organizationId: string; accountId: string; connectedByUserId: string };

/**
 * Estado + acciones de la conexión de Google de la organización ACTIVA
 * (`/api/organizations/active/google-connection*`, ver
 * src/gtm/organization-google-connection-routes.ts y ARCHITECTURE.md 13.7)
 * — reemplaza al viejo modelo "cuenta de Google del usuario, compartida
 * entre todas sus organizaciones".
 */
export function useOrganizationGoogleConnection() {
  const queryClient = useQueryClient();

  const { data: connection, isLoading } = useQuery({
    queryKey: ['organization-google-connection'],
    queryFn: () => api.get<OrganizationGoogleConnection>('/organizations/active/google-connection'),
  });

  function invalidateAfterChange() {
    queryClient.invalidateQueries({ queryKey: ['organization-google-connection'] });
    queryClient.invalidateQueries({ queryKey: ['properties'] });
    queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
  }

  const claimConnection = useMutation({
    mutationFn: () => api.post<RequestConnectionResult>('/organizations/active/google-connection'),
    onSuccess: invalidateAfterChange,
  });

  const disconnectConnection = useMutation({
    mutationFn: () => api.delete<{ disconnected: string[]; revokeFailures: string[] }>('/organizations/active/google-connection'),
    onSuccess: invalidateAfterChange,
  });

  return { connection, isLoading, claimConnection, disconnectConnection };
}

/** Propiedades de la organización activa que quedarían desconectadas si se reemplaza su conexión de Google — para el modal de confirmación ANTES de mandar a la pantalla de consentimiento. */
export function useOrganizationDependentProperties(enabled: boolean) {
  return useQuery({
    queryKey: ['organization-google-connection-dependent-properties'],
    queryFn: () => api.get<{ alias: string }[]>('/organizations/active/google-connection/dependent-properties'),
    enabled,
  });
}
