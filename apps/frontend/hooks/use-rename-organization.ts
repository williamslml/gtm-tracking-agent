'use client';

import { useState } from 'react';
import { authClient } from '../lib/auth-client';

/**
 * Renombrar una organización — "el editar nombre siempre se podrá" (pedido
 * explícito). No hace falta ninguna ruta de backend propia:
 * `authClient.organization.update()` de Better Auth ya alcanza (gateado
 * owner+admin del lado del servidor) y refresca solo `useListOrganizations()`/
 * `useActiveOrganization()`. Nunca inventa el error: lo que devuelve Better
 * Auth se muestra tal cual, mismo criterio que use-complete-org-setup.ts.
 */
export function useRenameOrganization() {
  const [isPending, setIsPending] = useState(false);

  async function rename(organizationId: string, name: string): Promise<{ ok: true } | { error: string }> {
    setIsPending(true);
    const { error } = await authClient.organization.update({ organizationId, data: { name } });
    setIsPending(false);
    if (error) return { error: error.message ?? 'No se pudo cambiar el nombre.' };
    return { ok: true };
  }

  return { rename, isPending };
}
