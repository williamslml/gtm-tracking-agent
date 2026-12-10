'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { EventContract } from '../lib/types';

export function useEventContracts(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['event-contracts', propertyAlias],
    queryFn: () => api.get<EventContract[]>(`/properties/${propertyAlias}/event-contracts`),
    enabled: propertyAlias !== null,
  });
}

export interface CreateEventContractInput {
  eventName: string;
  emitterProperty: string;
  emitterItemId: string;
  receiverProperty: string;
  receiverItemId: string;
  parametersSchema: Record<string, unknown>;
  mechanism: 'dataLayer' | 'postMessage' | 'server_side';
}

/**
 * Confirmación humana real de un contrato de evento cruzado — ver
 * src/gtm/event-contracts-routes.ts. El modelo solo lo "propone" como texto
 * en el chat (ARCHITECTURE.md 12.2); esta mutation es la única forma de que
 * quede efectivamente registrado.
 */
export function useCreateEventContract() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateEventContractInput) => api.post<{ id: string }>('/event-contracts', input),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['event-contracts', variables.emitterProperty] });
      queryClient.invalidateQueries({ queryKey: ['event-contracts', variables.receiverProperty] });
    },
  });
}
