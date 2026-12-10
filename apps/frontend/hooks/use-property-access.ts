'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { PropertyAccessGrant, PropertyRole } from '../lib/types';

export function usePropertyAccessGrants(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['property-access', propertyAlias],
    queryFn: () => api.get<PropertyAccessGrant[]>(`/properties/${propertyAlias}/access`),
    enabled: propertyAlias !== null,
  });
}

export function useGrantPropertyAccess(propertyAlias: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    // La propiedad viaja con la mutación: si se cambia de propiedad mientras está
    // en curso, el resultado se guarda en la que corresponde y no en la nueva.
    mutationFn: async (input: { userId: string; role: PropertyRole }) => ({
      alias: propertyAlias,
      grants: await api.post<PropertyAccessGrant[]>(`/properties/${propertyAlias}/access`, input),
    }),
    onSuccess: ({ alias, grants }) => {
      queryClient.setQueryData(['property-access', alias], grants);
      // Si la persona se cambió su propio rol, los botones deben reflejarlo.
      void queryClient.invalidateQueries({ queryKey: ['my-property-role', alias] });
    },
  });
}

export function useRevokePropertyAccess(propertyAlias: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string) => ({
      alias: propertyAlias,
      grants: await api.delete<PropertyAccessGrant[]>(`/properties/${propertyAlias}/access/${userId}`),
    }),
    onSuccess: ({ alias, grants }) => {
      queryClient.setQueryData(['property-access', alias], grants);
      void queryClient.invalidateQueries({ queryKey: ['my-property-role', alias] });
    },
  });
}
