'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface OrganizationDeletionStatus {
  pendingDeletion: boolean;
  requestedAt: string | null;
  daysUntilDeletion: number | null;
  propertyCount: number;
}

export type RequestOrganizationDeletionResult =
  | { deleted: true }
  | { deleted: false; requestedAt: string; daysUntilDeletion: number; disconnected: string[]; revokeFailures: string[] };

/**
 * Estado + acciones de eliminación de una organización explícita
 * (src/auth/organization-deletion-routes.ts, por `:organizationId` en la
 * URL) — pedido explícito: eliminar una organización no requiere tenerla
 * activa primero. El servidor verifica el rol `owner` server-side contra
 * `member` para ESA organización puntual, nunca confía en el id de la URL.
 */
export function useOrganizationDeletion(organizationId: string | undefined) {
  const queryClient = useQueryClient();

  const { data: status, isLoading } = useQuery({
    queryKey: ['organization-deletion-status', organizationId],
    queryFn: () => api.get<OrganizationDeletionStatus>(`/organizations/${organizationId}/deletion-status`),
    enabled: Boolean(organizationId),
  });

  function invalidateAfterChange() {
    queryClient.invalidateQueries({ queryKey: ['organization-deletion-status', organizationId] });
    queryClient.invalidateQueries({ queryKey: ['properties'] });
    queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    queryClient.invalidateQueries({ queryKey: ['my-organization-roles'] });
    queryClient.invalidateQueries({ queryKey: ['organization-property-counts'] });
  }

  const requestDeletion = useMutation({
    mutationFn: () => api.post<RequestOrganizationDeletionResult>(`/organizations/${organizationId}/deletion-request`),
    onSuccess: invalidateAfterChange,
  });

  const cancelDeletion = useMutation({
    mutationFn: () => api.delete<{ cancelled: true }>(`/organizations/${organizationId}/deletion-request`),
    onSuccess: invalidateAfterChange,
  });

  return { status, isLoading, requestDeletion, cancelDeletion };
}
