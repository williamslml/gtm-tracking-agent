'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

/** Cuántas propiedades activas (conectadas) tiene cada organización del usuario — mismo patrón que use-my-organization-roles.ts. Una organización ausente del resultado tiene 0. */
export function useOrganizationPropertyCounts() {
  const { data } = useQuery({
    queryKey: ['organization-property-counts'],
    queryFn: () => api.get<Record<string, number>>('/organizations/active-property-counts'),
  });

  const countsByOrgId = new Map(Object.entries(data ?? {}));
  return { countsByOrgId };
}
