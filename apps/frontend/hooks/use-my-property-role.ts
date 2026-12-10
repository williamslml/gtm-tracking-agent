'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { PropertyRole } from '../lib/types';

const PROPERTY_ROLE_RANK: Record<PropertyRole, number> = { viewer: 0, editor: 1, approver: 2, admin: 3 };

/** Rol de la sesión sobre la propiedad activa — M3 (enforcement), ver src/access/routes.ts (GET .../my-role). Usado para ocultar/deshabilitar botones de acción, nunca como el único chequeo (el backend igual los exige, ver src/lib/authorize.ts). */
export function useMyPropertyRole(propertyAlias: string | null) {
  const { data, isLoading } = useQuery({
    queryKey: ['my-property-role', propertyAlias],
    queryFn: () => api.get<{ role: PropertyRole | null }>(`/properties/${propertyAlias}/my-role`),
    enabled: propertyAlias !== null,
  });

  const role = data?.role ?? null;
  function hasAtLeast(minRole: PropertyRole): boolean {
    return role !== null && PROPERTY_ROLE_RANK[role] >= PROPERTY_ROLE_RANK[minRole];
  }

  return { role, hasAtLeast, isLoading };
}
