'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export type OrganizationRole = 'owner' | 'admin' | 'member';

export interface MyOrganizationRole {
  organizationId: string;
  role: OrganizationRole;
}

/** El rol del usuario en CADA una de sus organizaciones (puede pertenecer a varias, ver ARCHITECTURE.md 13.4) — `organization.list()` de better-auth no trae el rol embebido. */
export function useMyOrganizationRoles() {
  const { data } = useQuery({
    queryKey: ['my-organization-roles'],
    queryFn: () => api.get<MyOrganizationRole[]>('/organizations/my-roles'),
  });

  const rolesByOrgId = new Map((data ?? []).map((row) => [row.organizationId, row.role]));
  return { rolesByOrgId };
}
