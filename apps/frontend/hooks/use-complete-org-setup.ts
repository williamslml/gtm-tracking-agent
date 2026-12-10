'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authClient } from '../lib/auth-client';
import { slugify } from '../lib/utils';
import { resetScopedData } from '../lib/session-data';

/**
 * Crear la organización + activarla — compartido entre "Registrarme →
 * organización nueva" (login-panel.tsx) y "/complete-profile → organización
 * nueva" (primer login por Google sin organización todavía). Nunca inventa
 * el error: lo que devuelve `authClient.organization.create` se muestra tal
 * cual.
 *
 * Invalida TODO TanStack Query al terminar — mismo criterio que
 * useActiveOrganization.setActiveOrganizationId() (bug real encontrado: sin
 * esto, el rol del selector del sidebar quedaba en blanco hasta que algo más
 * disparara un refetch, ej. cambiar de organización — `my-organization-roles`
 * y el resto de los datos scopeados a organización no se enteran solos de
 * que Better Auth ya activó una organización nueva).
 */
export function useCreateOrganizationAndActivate() {
  const [isPending, setIsPending] = useState(false);
  const queryClient = useQueryClient();

  async function createAndActivate(organizationName: string): Promise<{ organizationId: string } | { error: string }> {
    setIsPending(true);
    const { data: org, error } = await authClient.organization.create({
      name: organizationName,
      slug: slugify(organizationName),
    });
    if (error || !org) {
      setIsPending(false);
      return { error: error?.message ?? 'No se pudo crear la organización.' };
    }
    await authClient.organization.setActive({ organizationId: org.id });
    await resetScopedData(queryClient);
    setIsPending(false);
    return { organizationId: org.id };
  }

  return { createAndActivate, isPending };
}
