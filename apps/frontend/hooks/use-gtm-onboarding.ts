'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import { spaceAttestationHeaders } from '../lib/space-attestation';
import type { GtmAccount, GtmContainer, GtmProperty } from '../lib/types';

/**
 * Cuentas de GTM visibles con la conexión del wizard (src/gtm/onboarding-routes.ts)
 * — solo se pide una vez el admin ya conectó GTM_ONBOARDING_SCOPES.
 * `retry: false`: sin conexión de Google (o sin el scope de administrar
 * usuarios) esto falla siempre con el mismo error — reintentar 3 veces con
 * backoff (default de TanStack Query) solo agrega ~7s de "Cargando…" antes
 * de mostrar el botón real de "Conectar con Google Tag Manager" (bug real
 * reportado por el usuario).
 */
export function useGtmAccounts(enabled: boolean) {
  return useQuery({ queryKey: ['gtm-onboarding-accounts'], queryFn: () => api.get<GtmAccount[]>('/gtm-onboarding/accounts'), enabled, retry: false });
}

export function useGtmContainers(accountId: string | null) {
  return useQuery({
    queryKey: ['gtm-onboarding-containers', accountId],
    queryFn: () => api.get<GtmContainer[]>(`/gtm-onboarding/accounts/${accountId}/containers`),
    enabled: accountId !== null,
    retry: false,
  });
}

/** Crea un contenedor nuevo dentro de la cuenta elegida — POST /api/gtm-containers (src/gtm/container-routes.ts), gateado requireOrgAdmin igual que el resto del wizard. */
export function useCreateContainer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { accountId: string; name: string; usageContext: Array<'web' | 'android' | 'ios'> }) =>
      api.post<{ containerId: string; publicId: string }>('/gtm-containers', input),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['gtm-onboarding-containers', variables.accountId] });
    },
  });
}

/**
 * Paso final: otorga Edit/Publish a las Service Accounts y registra la
 * propiedad — POST /api/gtm-onboarding/setup. Correr el wizard con el mismo
 * alias de una propiedad ya desconectada es una reconexión (el backend la
 * reactiva, `registerProperty` en src/gtm/client.ts limpia `disconnectedAt`)
 * — hay que invalidar TAMBIÉN `disconnected-properties`, si no, esa lista
 * queda con el dato viejo y sigue mostrando "Reconectar" para algo que ya se
 * reconectó (bug real reportado por el usuario: "no reconoció que era una
 * reconexión").
 */
export function useSetupProperty() {
  const queryClient = useQueryClient();
  return useMutation({
    // El espacio activo sirve el SDK de la propiedad: viaja su atestación firmada por el proceso principal.
    mutationFn: async (input: { alias: string; accountId: string; containerId: string; baseUrl: string }) => {
      const headers = await spaceAttestationHeaders();
      return Object.keys(headers).length > 0
        ? api.post<GtmProperty>('/gtm-onboarding/setup', input, { headers })
        : api.post<GtmProperty>('/gtm-onboarding/setup', input);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    },
  });
}
